import { expect, mock, test } from 'claude-code/testing'
import type { On } from 'claude-code'

import {
  CONDUCTOR_SECTION_ID,
  OFF_NOTICE,
  REMINDER,
  canSpawn,
  clampEffort,
  conductorText,
  denyText,
  isReport,
  leavesModelOut,
  missingFields,
} from '../hooks/plan'
import { above, isFable, readPin, wouldRunOnFable } from '../hooks/pins'

const CORE_SECTIONS = [{ id: 'intro', text: 'core intro', scope: 'shared' as const }]

// No drive letter: on macOS 'C:/x' is a relative path, and on Windows the engine
// adds one to '/x', which `norm` below takes off again.
const HOME = '/Users/T/.claude'

// The working folder, inside a repository when the tree has a .git above it.
const CWD = '/code/repo/proj'

function agentFile(name: string, model?: string): string {
  return `---\nname: ${name}\ndescription: Does ${name}'s work.\n${model ? `model: ${model}\n` : ''}---\nGo.`
}

// Agent files as they lie on disk: one plugin agent and one user agent pin a
// model; `helper` says inherit, which is no pin.
const TREE: Record<string, string> = {
  [`${HOME}/plugins/installed_plugins.json`]: JSON.stringify({
    version: 2,
    plugins: { 'caveman@caveman': [{ scope: 'user', installPath: `${HOME}/plugins/cache/caveman` }] },
  }),
  [`${HOME}/plugins/cache/caveman/agents/cavecrew-reviewer.md`]: '---\nname: cavecrew-reviewer\nmodel: haiku\n---\nReview.',
  [`${HOME}/agents/analysis-verifier.md`]: '---\r\nname: analysis-verifier\r\ndescription: Checks.\r\nmodel: opus\r\n---\r\nVerify.',
  [`${HOME}/agents/helper.md`]: agentFile('helper', 'inherit'),
}

// A file system over `tree`: a missing file or folder rejects, as on disk.
function disk(on: On, tree: Record<string, string>, switches: Record<string, boolean>) {
  const norm = (p: string) => p.replace(/\\/g, '/').replace(/^[A-Za-z]:/, '')
  on('env.get', (_, e) => ({ value: e.name === 'USERPROFILE' ? '/Users/T' : undefined }))
  on('settings.read', () => ({ value: { enabledPlugins: switches } }))
  on('session.cwd', () => ({ value: CWD }))
  on('fs.read', (_, e) => {
    const text = tree[norm(e.path)]

    if (text === undefined) {
      throw new Error(`ENOENT ${e.path}`)
    }

    return { value: text }
  })
  on('fs.exists', (_, e) => ({ value: Object.keys(tree).some(p => p === norm(e.path) || p.startsWith(`${norm(e.path)}/`)) }))
  on('fs.list', (_, e) => {
    const dir = `${norm(e.path)}/`
    const below = Object.keys(tree)
      .filter(p => p.startsWith(dir))
      .map(p => p.slice(dir.length))

    if (below.length === 0) {
      throw new Error(`ENOENT ${e.path}`)
    }

    const kinds = new Map(below.map(p => [p.split('/')[0] ?? '', p.includes('/') ? ('dir' as const) : ('file' as const)]))

    return { value: [...kinds].map(([name, kind]) => ({ name, kind, size: 1, mtimeMs: 0, isLink: false })) }
  })
}

// The world beneath the mod: core's system prompt, the disk, the session, the
// UI calls, and the Agent tool, which records what actually reached it.
function engine(on: On, tree: Record<string, string> = TREE, turns = 0, switches: Record<string, boolean> = {}, tools: string[] | null = ['Agent', 'Bash']) {
  const seen: Record<string, unknown>[] = []
  const notes: (readonly string[] | undefined)[] = []
  const spawned: (string | undefined)[] = []
  mock.clock(on, { now: Date.UTC(2026, 10, 10, 12) })
  disk(on, tree, switches)

  on('tool.list', () => {
    if (tools === null) {
      throw new Error('no list')
    }

    return { value: tools.map(name => ({ name, description: name, mcp: false })) }
  })
  on('prompt.compose', () => ({ sections: CORE_SECTIONS }))
  on('prompt.submit', (_, e) => {
    notes.push(e.context)

    return { text: e.text }
  })
  on('tool.call', (_, e) => {
    seen.push({ ...e })

    return { result: {} }
  })
  on('agent.spawn', (_, e) => {
    spawned.push(e.model)

    return { model: e.model ?? e.parentModel, agentId: 'a1' }
  })
  on('session.compact', (_, e) => ({ messages: e.messages }))
  on('command.register', () => ({ value: { command: 'agent-router' } }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.model', () => ({ value: 'claude-fable-5-1' }))
  on('session.turns', () => ({ value: turns }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }) as never)
  on('ui.toast', () => ({ value: undefined }))
  on('ui.status', () => ({ value: undefined }))
  on('ui.invalidate', () => ({ value: undefined }))
  on('ui.render', ($, e) => {
    const { Text } = $.ui.resolve(e)

    return <Text>engine band</Text>
  })

  return { seen, notes, spawned }
}

// A full prompt.compose input, as core raises it.
function compose(tools: string[], traits: 'analysis'[] = []) {
  return {
    model: 'claude-fable-5-1',
    promptModel: 'claude-fable-5-1',
    surfaces: [],
    tools,
    outputStyle: null,
    traits,
  }
}

function typed(text: string) {
  return { text, wait: false, origin: { kind: 'composer' as const } }
}

// A background task's report, as the engine submits it.
function report(text: string) {
  return { text, wait: false, origin: { kind: 'task-notification' as const } }
}

function command(args: string) {
  return {
    command: 'agent-router',
    args,
    origin: { kind: 'composer' as const },
    presentation: { isFullscreen: false, columns: 80 },
  }
}

// An agent.spawn input, as the engine raises it for a Workflow script's agent().
function workflowAgent(model?: string, subagentType = 'workflow-subagent', parentModel = 'claude-fable-5-2') {
  return {
    tool_use_id: 'toolu_1',
    prompt: 'Look.',
    description: 'look',
    subagentType,
    provider: { plugin: 'engine', tier: 'core' as const },
    parentModel,
    background: true,
    fork: false,
    workflow: { runId: 'wf_1', agentIndex: 1 },
    ...(model === undefined ? {} : { model }),
  }
}

const BAND = {
  plugin: 'agent-router',
  component: 'AbovePrompt',
  props: {
    hasSurvey: false,
    isCollapsed: false,
    isWorking: false,
    maxRows: 10,
    bodyColumns: 100,
    scroll: { offset: 0, bodyRows: 10 },
    view: {},
  },
} as const

const SPAWN = {
  tool: 'Agent',
  description: 'Find the config loader',
  prompt: 'Find where config.json is loaded in this repo.',
  subagent_type: 'caveman:cavecrew-investigator',
} as const

test('off: no section, no notes, and the spawn runs exactly as asked', async ($, on) => {
  mock.store(on, { enabled: false })
  const world = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const prompt = await $.prompt.compose(compose(['Agent', 'Read']))
  await $.prompt.submit(typed('hello'))
  await $.tool.call(SPAWN)

  expect(prompt.sections.map(s => s.id)).toEqual(['intro'])
  expect(world.notes).toEqual([undefined])
  expect(world.seen[0]?.model).toBe(undefined)
})

test('on: the conductor section goes last in a thread that can spawn, nowhere else', async ($, on) => {
  mock.store(on, { enabled: true, cap: 'high' })
  engine(on)

  const main = await $.prompt.compose(compose(['Agent', 'Read']))
  const subagent = await $.prompt.compose(compose(['Read', 'Grep']))

  expect(main.sections.map(s => s.id)).toEqual(['intro', CONDUCTOR_SECTION_ID])
  const section = main.sections[1]!
  expect(section.scope).toBe('session')
  expect(section.text).toMatch(/Act as the conductor/)
  expect(section.text).toMatch(/never fable/)
  expect(section.text).toMatch(/capped effort at high/)
  expect(section.text).toMatch(/- analysis-verifier: opus\n {2}- caveman:cavecrew-reviewer: haiku/)
  expect(subagent.sections.map(s => s.id)).toEqual(['intro'])
})

test('a session that starts on gets reminders only: its system prompt has the rules', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  await $.prompt.submit(typed('build the thing'))
  await $.prompt.compose(compose(['Agent']))
  await $.prompt.submit(typed('and test it'))

  expect(world.notes).toEqual([[REMINDER], [REMINDER]])
})

test('a resumed session that is on gets the full rules once: its old prompt may predate the switch', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on, TREE, 3)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  await $.prompt.submit(typed('carry on'))
  await $.prompt.submit(typed('next'))

  expect(world.notes[0]?.[0]).toMatch(/# Conductor mode/)
  expect(world.notes[1]).toEqual([REMINDER])
})

test('switched on mid-session: full rules once, then reminders; switched off: one notice', async ($, on) => {
  mock.store(on, { enabled: false })
  const world = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  await $.prompt.submit(typed('before'))
  await $.command.run(command('on'))
  await $.prompt.submit(typed('first after on'))
  await $.prompt.submit(typed('second after on'))
  await $.command.run(command('off'))
  await $.prompt.submit(typed('first after off'))
  await $.prompt.submit(typed('second after off'))

  expect(world.notes[0]).toBe(undefined)
  expect(world.notes[1]?.[0]).toMatch(/# Conductor mode/)
  expect(world.notes[2]).toEqual([REMINDER])
  expect(world.notes[3]).toEqual([OFF_NOTICE])
  expect(world.notes[4]).toBe(undefined)
})

test('on: an agent that pins its own model may leave model out; others may not', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on)

  await $.tool.call({ ...SPAWN, subagent_type: 'analysis-verifier', effort: 'high' })
  await $.tool.call({ ...SPAWN, subagent_type: 'caveman:cavecrew-reviewer', model: 'sonnet', effort: 'low' })
  const generic = await $.tool.call({ ...SPAWN, subagent_type: 'general-purpose', effort: 'low' })
  const inherits = await $.tool.call({ ...SPAWN, subagent_type: 'helper', effort: 'low' })

  expect(world.seen.length).toBe(2)
  expect(world.seen[0]?.model).toBe(undefined)
  expect(world.seen[1]?.model).toBe('sonnet')
  expect(generic.deny).toMatch(/set model on this Agent call/)
  expect(generic.deny).toMatch(/analysis-verifier: opus/)
  expect(inherits.deny).toMatch(/set model on this Agent call/)
  const status = await $.command.run(command('status'))
  expect(status.text).toMatch(/analysis-verifier \| opus \(own\) \| high {2}passed/)
  expect(status.text).toMatch(/cavecrew-reviewer \| sonnet \| low {2}passed \(over its own haiku\)/)
  expect(status.text).toMatch(/keep their own model .*analysis-verifier opus, caveman:cavecrew-reviewer haiku\./)
})

test('on: a subagent asked to run on fable is refused', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on)

  const alias = await $.tool.call({ ...SPAWN, model: 'fable', effort: 'low' })

  expect(world.seen.length).toBe(0)
  expect(alias.deny).toMatch(/never fable/)
  const status = await $.command.run(command('status'))
  expect(status.text).toMatch(/cavecrew-investigator \| fable \| low {2}refused \(fable\)/)
})

test('on: with no plugin list on disk, user pins still apply and nothing breaks', async ($, on) => {
  mock.store(on, { enabled: true })
  const tree = { ...TREE }
  delete tree[`${HOME}/plugins/installed_plugins.json`]
  const world = engine(on, tree)

  await $.tool.call({ ...SPAWN, subagent_type: 'analysis-verifier', effort: 'high' })
  const reviewer = await $.tool.call({ ...SPAWN, subagent_type: 'caveman:cavecrew-reviewer', effort: 'low' })

  expect(world.seen.length).toBe(1)
  expect(reviewer.deny).toMatch(/set model/)
})

test('on: a call missing model or effort is refused with the rules, and never runs', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on)

  const bare = await $.tool.call(SPAWN)
  const noEffort = await $.tool.call({ ...SPAWN, model: 'haiku' })

  expect(world.seen.length).toBe(0)
  expect(bare.deny).toMatch(/set model and effort/)
  expect(bare.deny).toMatch(/Pick the cheapest model/)
  expect(noEffort.deny).toMatch(/set effort on this Agent call/)
})

test('on: a complete call runs unchanged; the cap lowers effort', async ($, on) => {
  mock.store(on, { enabled: true, cap: 'medium' })
  const world = engine(on)

  await $.tool.call({ ...SPAWN, model: 'haiku', effort: 'low' })
  await $.tool.call({ ...SPAWN, subagent_type: 'analysis-verifier', model: 'opus', effort: 'max' })

  expect(world.seen[0]?.effort).toBe('low')
  expect(world.seen[1]?.model).toBe('opus')
  expect(world.seen[1]?.effort).toBe('medium')
  const status = await $.command.run(command('status'))
  expect(status.text).toMatch(/analysis-verifier \| opus \| medium {2}capped \(asked max\)/)
})

test('on: a fork is never checked', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on)

  await $.tool.call({ ...SPAWN, subagent_type: 'fork' })

  expect(world.seen[0]?.subagent_type).toBe('fork')
})

test('the band button turns conductor mode on and off, under whatever is beneath it', async ($, on) => {
  mock.store(on, { enabled: false })
  engine(on)

  for (const surface of ['desktop', 'terminal'] as const) {
    const ui = await $.ui.mount({ ...BAND, surface })
    expect((await ui.find({ key: 'agent-router' }))?.props.label).toBe('♪ Conductor')
    expect(await ui.find({ type: 'Text', text: /engine band/ })).toBeDefined()

    await ui.press({ key: 'agent-router' })
    await ui.redraw()
    expect((await ui.find({ key: 'agent-router' }))?.props.label).toBe('♪ Conductor: ON')
    // No hint text: the only Text is the engine's own band line.
    expect((await ui.findAll({ type: 'Text' })).map(t => t.text)).toEqual(['engine band'])
    const status = await $.command.run(command('status'))
    expect(status.text).toMatch(/Conductor mode is ON/)

    await ui.press({ key: 'agent-router' })
    await ui.redraw()
    expect((await ui.find({ key: 'agent-router' }))?.props.label).toBe('♪ Conductor')
    await ui.unmount()
  }
})

test('the band yields to a survey', async ($, on) => {
  mock.store(on, { enabled: false })
  engine(on)

  const ui = await $.ui.mount({ ...BAND, props: { ...BAND.props, hasSurvey: true }, surface: 'desktop' })

  expect(await ui.find({ key: 'agent-router' })).toBeUndefined()
  expect(await ui.find({ type: 'Text', text: /engine band/ })).toBeDefined()
  await ui.unmount()
})

test('the toggle command turns conductor mode on and off', async ($, on) => {
  mock.store(on, {})
  engine(on)

  const turnedOn = await $.command.run(command('on'))
  const status = await $.command.run(command('status'))
  const turnedOff = await $.command.run(command('off'))
  const after = await $.command.run(command(''))
  const badCap = await $.command.run(command('cap huge'))

  expect(turnedOn.text).toMatch(/Conductor mode ON/)
  expect(status.text).toMatch(/is ON/)
  expect(turnedOff.text).toMatch(/Conductor mode OFF/)
  expect(after.text).toMatch(/is OFF/)
  expect(badCap.text).toMatch(/Cap must be one of/)
})

test('cap set by command clamps the next spawn; a slash command carries no note', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const capped = await $.command.run(command('cap medium'))
  await $.tool.call({ ...SPAWN, model: 'opus', effort: 'xhigh' })
  await $.prompt.submit({ ...typed('/agent-router status'), command: { name: 'agent-router', args: 'status' } })

  expect(capped.text).toBe('agent-router effort cap: medium.')
  expect(world.seen[0]?.effort).toBe('medium')
  expect(world.notes).toEqual([undefined])
})

test('pure helpers', async () => {
  expect(clampEffort('max', 'high')).toBe('high')
  expect(clampEffort('low', 'high')).toBe('low')
  expect(missingFields({}, false)).toEqual(['model', 'effort'])
  expect(missingFields({}, true)).toEqual(['effort'])
  expect(missingFields({ model: 'opus', effort: 'low' }, false)).toEqual([])
  expect(isFable('fable')).toBe(true)
  expect(isFable('claude-fable-5-2')).toBe(true)
  expect(isFable('opus')).toBe(false)
  expect(isFable(undefined)).toBe(false)
  expect(conductorText('max', new Map())).not.toMatch(/capped|set their own model/)
  expect(denyText(['model'], 'low', new Map())).toMatch(/capped effort at low/)
})

test('readPin: frontmatter forms', async () => {
  expect(readPin(agentFile('a', 'opus'))).toEqual({ name: 'a', model: 'opus' })
  expect(readPin(agentFile('a', 'Inherit'))).toEqual({ name: 'a', model: 'inherit' })
  expect(readPin(agentFile('a'))).toEqual({ name: 'a', model: 'inherit' })
  expect(readPin('---\nname: a\nmodel: opus\n---\n')).toBe(null) // no description: the engine takes it for no agent
  expect(readPin('---\ndescription: d\nmodel: opus\n---\n')).toBe(null) // no name
  expect(readPin('no frontmatter\nmodel: opus')).toBe(null)
  // a plugin's file is an agent whatever it holds
  expect(readPin('\uFEFF---\r\nmodel: "sonnet"  # pinned\r\n---\r\n', 'beta.md')).toEqual({ name: 'beta', model: 'sonnet' })
  expect(readPin('no frontmatter\nmodel: opus', 'x.md')).toEqual({ name: 'x', model: 'inherit' })
})

test('above: the folders over a folder, nearest first', async () => {
  expect(above('/a/b')).toEqual(['/a', ''])
  expect(above('C:\\a\\b')).toEqual(['C:\\a', 'C:'])
})

// The desktop app never asks the mod for a section in Code Mode (2.1.358), so the
// rules cannot wait for the system prompt: the first message has to bring them.
const CODE_MODE = ['Poll', 'REPL']

test('Code Mode in the app, where no system prompt is composed: the first message brings the rules, once', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on, TREE, 0, {}, CODE_MODE)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  await $.prompt.submit(typed('build the thing'))
  await $.prompt.submit(typed('and test it'))
  await $.prompt.submit(typed('and ship it'))

  expect(world.notes[0]?.[0]).toMatch(/^# Conductor mode/)
  expect(world.notes.slice(1)).toEqual([[REMINDER], [REMINDER]])
})

test('Code Mode in a terminal, which does compose one: the message has the rules, the system prompt no second copy', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on, TREE, 0, {}, ['Agent', 'REPL'])
  await $.session.start({ cwd: '/', surface: 'terminal', isInteractive: true })

  await $.prompt.submit(typed('build the thing'))
  const main = await $.prompt.compose(compose(['Agent', 'REPL']))
  await $.prompt.submit(typed('and test it'))

  expect(world.notes[0]?.[0]).toMatch(/^# Conductor mode/)
  expect(main.sections.map(s => s.id)).toEqual(['intro'])
  expect(world.notes[1]).toEqual([REMINDER])
})

test('Code Mode with the system prompt composed before the message: the prompt has the rules, the message a reminder', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on, TREE, 0, {}, CODE_MODE)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  const main = await $.prompt.compose(compose(CODE_MODE))
  await $.prompt.submit(typed('build the thing'))

  expect(main.sections.map(s => s.id)).toEqual(['intro', CONDUCTOR_SECTION_ID])
  expect(world.notes).toEqual([[REMINDER]])
})

const SUMMARY = { role: 'user' as const, text: 'summary', toolUses: [] }
const KEPT = { role: 'assistant' as const, text: 'working on it', toolUses: [] }

test('Code Mode: a compaction puts the rules right behind the summary, and no message brings a second copy', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on, TREE, 0, {}, CODE_MODE)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  await $.prompt.submit(typed('one'))
  const first = await $.session.compact({ trigger: 'auto', messages: [SUMMARY, KEPT] })
  const second = await $.session.compact({ trigger: 'auto', messages: [SUMMARY] }) // no message in between
  await $.prompt.submit(typed('two'))
  const main = await $.prompt.compose(compose(['Agent', 'REPL'])) // a terminal composes one

  expect(first.messages?.map(m => m.text.slice(0, 16))).toEqual(['summary', '# Conductor mode', 'working on it'])
  expect(second.messages?.map(m => m.text.slice(0, 16))).toEqual(['summary', '# Conductor mode'])
  expect(world.notes[1]).toEqual([REMINDER])
  expect(main.sections.map(s => s.id)).toEqual(['intro'])

  await $.command.run(command('off'))
  await $.prompt.submit(typed('three'))
  expect(world.notes[2]).toEqual([OFF_NOTICE])
})

test('a compaction is left as it is outside Code Mode, while off, ahead of time, and for a subagent', async ($, on) => {
  mock.store(on, { enabled: true })
  const tools = ['Agent', 'Bash']
  engine(on, TREE, 0, {}, tools)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  const count = async (e: object) => (await $.session.compact({ trigger: 'auto', messages: [SUMMARY], ...e } as never)).messages?.length

  expect(await count({})).toBe(1)
  tools.splice(0, 2, 'REPL', 'Poll')
  expect(await count({})).toBe(2)
  expect(await count({ trigger: 'precompute' })).toBe(1)
  expect(await count({ agentId: 'a1' })).toBe(1)
  await $.command.run(command('off'))
  expect(await count({})).toBe(1)
})

test('Code Mode with conductor off: no rules; switched on later: the next message brings them', async ($, on) => {
  mock.store(on, {})
  const world = engine(on, TREE, 0, {}, CODE_MODE)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  await $.prompt.submit(typed('one'))
  await $.command.run(command('on'))
  await $.prompt.submit(typed('two'))
  await $.prompt.submit(typed('three'))

  expect(world.notes[0]).toBeUndefined()
  expect(world.notes[1]?.[0]).toMatch(/^# Conductor mode/)
  expect(world.notes[2]).toEqual([REMINDER])
})

test('a tool list that cannot be read changes nothing: the second message still brings the rules', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on, TREE, 0, {}, null)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  await $.prompt.submit(typed('one'))
  await $.prompt.submit(typed('two'))

  expect(world.notes[0]).toEqual([REMINDER])
  expect(world.notes[1]?.[0]).toMatch(/^# Conductor mode/)
})

test('rules missing from the system prompt go with the next message, once', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  await $.prompt.submit(typed('one'))
  await $.prompt.compose(compose(['SomeNewTool']))
  await $.prompt.submit(typed('two'))
  await $.prompt.compose(compose(['SomeNewTool']))
  await $.prompt.submit(typed('three'))
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'summary', toolUses: [] }] })
  await $.prompt.compose(compose(['SomeNewTool']))
  await $.prompt.submit(typed('four'))
  await $.prompt.submit(typed('five'))

  expect(world.notes.map(n => (n?.[0] === REMINDER ? 'reminder' : n?.[0]?.slice(0, 16)))).toEqual([
    'reminder',
    '# Conductor mode',
    'reminder',
    '# Conductor mode',
    'reminder',
  ])
})

test('a /context render, which is never sent, does not count as a missing section', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  await $.prompt.compose(compose(['Agent']))
  await $.prompt.compose(compose([], ['analysis']))
  await $.prompt.submit(typed('one'))

  expect(world.notes).toEqual([[REMINDER]])
})

test('switched on mid-session, then compacted: the new system prompt has the rules, no second copy', async ($, on) => {
  mock.store(on, { enabled: false })
  const world = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  await $.prompt.compose(compose(['Agent']))
  await $.command.run(command('on'))
  await $.prompt.submit(typed('one'))
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'summary', toolUses: [] }] })
  const after = await $.prompt.compose(compose(['Agent']))
  await $.prompt.submit(typed('two'))

  expect(world.notes[0]?.[0]).toMatch(/# Conductor mode/)
  expect(after.sections.map(s => s.id)).toEqual(['intro', CONDUCTOR_SECTION_ID])
  expect(world.notes[1]).toEqual([REMINDER])
})

test('a background report gets no reminder, but still carries a switch', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  await $.prompt.submit(report('task 1 is done'))
  await $.command.run(command('off'))
  await $.prompt.submit(report('task 2 is done'))
  await $.command.run(command('on'))
  await $.prompt.submit(report('task 3 is done'))

  expect(world.notes[0]).toBe(undefined)
  expect(world.notes[1]).toEqual([OFF_NOTICE])
  expect(world.notes[2]?.[0]).toMatch(/# Conductor mode/)
})

test('agents of a switched-off plugin are not listed as pinned', async ($, on) => {
  mock.store(on, { enabled: true })
  engine(on, TREE, 0, { 'caveman@caveman': false })

  const main = await $.prompt.compose(compose(['Agent']))

  expect(main.sections[1]?.text).toMatch(/- analysis-verifier: opus/)
  expect(main.sections[1]?.text).not.toMatch(/cavecrew/)
})

test('on: an agent pinned to fable must be given a model', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on, { ...TREE, [`${HOME}/agents/dreamer.md`]: agentFile('dreamer', 'fable') })

  const own = await $.tool.call({ ...SPAWN, subagent_type: 'dreamer', effort: 'low' })
  await $.tool.call({ ...SPAWN, subagent_type: 'dreamer', effort: 'low', model: 'opus' })

  expect(own.deny).toMatch(/set model on this Agent call/)
  expect(own.deny).not.toMatch(/dreamer: fable/)
  expect(world.seen.map(c => c.model)).toEqual(['opus'])
})

test('on: calls launched together are all logged', async ($, on) => {
  mock.store(on, { enabled: true })
  engine(on)

  await Promise.all(
    ['a', 'b', 'c', 'd', 'e'].map(agent => $.tool.call({ ...SPAWN, subagent_type: agent, model: 'haiku', effort: 'low' })),
  )

  const status = await $.command.run(command('status'))
  expect((status.text ?? '').match(/ [a-e] \| haiku \| low {2}passed/g)?.length).toBe(5)
})

test('workflow agents: kept off fable while on, otherwise as the script asks', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on)

  await $.agent.spawn(workflowAgent()) // inherits the Fable chat
  await $.agent.spawn(workflowAgent('fable'))
  await $.agent.spawn(workflowAgent('haiku'))
  await $.agent.spawn(workflowAgent(undefined, 'analysis-verifier')) // sets opus itself
  await $.agent.spawn(workflowAgent(undefined, 'workflow-subagent', 'claude-opus-5-6'))
  await $.command.run(command('off'))
  await $.agent.spawn(workflowAgent())

  expect(world.spawned).toEqual(['opus', 'opus', 'haiku', undefined, undefined, undefined])
})

// What the model has been told, over every order of five steps, from on and from off:
// the rules exactly once while on, not in force while off.
for (const [where, tools, composes] of [
  ['Code Mode in the app', ['Poll', 'REPL'], false],
  ['Code Mode in a terminal', ['Agent', 'REPL'], true],
  ['ordinary tools', ['Agent', 'Bash'], true],
] as const) {
  test(`every order of on, off, message, compaction and /clear: ${where}`, { timeoutMs: 60000 } as never, async ($, on) => {
    mock.store(on, {})
    const world = engine(on, TREE, 0, {}, [...tools])
    const steps = ['on', 'off', 'message', 'compact', 'clear'] as const
    const bad: string[] = []

    for (let n = 0; n < 2 * 5 ** 5; n++) {
      const order = Array.from({ length: 5 }, (_, i) => steps[Math.floor(n / 2 / 5 ** i) % 5] ?? 'message')
      let isOnNow = n % 2 === 1
      let copies = 0 // of the rules in the conversation as the model has it
      let isOver = false // an off notice came after them
      let isNew = true // the next system prompt composed is sent

      await $.command.run(command(isOnNow ? 'on' : 'off'))
      await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

      for (const step of order) {
        if (step === 'on' || step === 'off') {
          await $.command.run(command(step))
          isOnNow = step === 'on'
        } else if (step === 'clear') {
          await $.session.end({ reason: 'clear', sessionId: 's1' } as never)
          ;[copies, isOver, isNew] = [0, false, true]
        } else if (step === 'compact') {
          const { messages } = await $.session.compact({ trigger: 'auto', messages: [SUMMARY, KEPT] })
          ;[copies, isOver, isNew] = [messages?.filter(m => m.text.startsWith('# Conductor')).length ?? 0, false, true]
        } else {
          await $.prompt.submit(typed('go on'))
          const note = world.notes.at(-1)?.[0] ?? ''

          if (note.startsWith('# Conductor')) {
            ;[copies, isOver] = [isOver ? 1 : copies + 1, false]
          } else if (note === OFF_NOTICE) {
            isOver = true
          }

          if (composes) {
            const { sections } = await $.prompt.compose(compose([...tools]))
            copies += isNew && sections.some(s => s.id === CONDUCTOR_SECTION_ID) ? 1 : 0
          }

          isNew = false

          if (isOnNow ? copies !== 1 || isOver : copies > 0 && !isOver) {
            bad.push(`${n % 2 === 1 ? 'on' : 'off'}: ${order.join(' ')}`)
            break
          }
        }
      }
    }

    expect(bad.slice(0, 5)).toEqual([])
  })
}

const FLOW = "export const meta = {name:'t',description:'d'}\n"

function workflow(input: Record<string, unknown>) {
  return { tool: 'Workflow', ...input } as never
}

test('a Workflow script that names no model is refused while on, with the rules', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on)

  const bare = await $.tool.call(workflow({ script: `${FLOW}return agent('look', { label: 'a' })` }))
  const named = await $.tool.call(workflow({ script: `${FLOW}return agent('look', { model: 'sonnet' })` }))
  const pinned = await $.tool.call(workflow({ script: `${FLOW}return agent('check', { agentType: 'analysis-verifier' })` }))
  const resumed = await $.tool.call(workflow({ script: `${FLOW}return agent('look')`, resumeFromRunId: 'wf_1' }))
  const saved = await $.tool.call(workflow({ name: 'code-review' }))

  expect(bare.deny).toMatch(/names no model/)
  expect(bare.deny).toMatch(/MODEL \(/)
  expect([named, pinned, resumed, saved].map(r => r.deny)).toEqual([undefined, undefined, undefined, undefined])
  expect(world.seen.length).toBe(4)

  await $.command.run(command('off'))
  expect((await $.tool.call(workflow({ script: `${FLOW}return agent('look')` }))).deny).toBeUndefined()
})

test('a Workflow script on disk is read; one that cannot be read runs as asked', async ($, on) => {
  mock.store(on, { enabled: true })
  engine(on, { ...TREE, '/wf/bare.js': `${FLOW}return agent('look')`, '/wf/named.js': `${FLOW}return agent('look', {model:'haiku'})` })

  expect((await $.tool.call(workflow({ scriptPath: '/wf/bare.js' }))).deny).toMatch(/names no model/)
  expect((await $.tool.call(workflow({ scriptPath: '/wf/named.js' }))).deny).toBeUndefined()
  expect((await $.tool.call(workflow({ scriptPath: '/wf/gone.js' }))).deny).toBeUndefined()
})

test('leavesModelOut: what counts as naming a model', async () => {
  const pins = new Map([['analysis-verifier', 'opus'], ['helper', 'inherit']])
  const out = (script: string) => leavesModelOut(script, pins)

  expect(out("agent('x')")).toBe(true)
  expect(out("agent('test the model, then the data')")).toBe(true) // the word in a prompt
  expect(out("agent('x', {agentType: 'helper'})")).toBe(true)
  expect(out("agent('x', {agentType: 'analysis-verifier'})")).toBe(false)
  expect(out("agent('x', {model: 'opus'})")).toBe(false)
  expect(out("const model = 'haiku'; agent('x', { model, effort })")).toBe(false)
  expect(out('agent(p, {"model":"sonnet"})')).toBe(false)
  expect(out("log('no agents here')")).toBe(false)
  expect(out('agent(`List the fields: name, model, effort.`)')).toBe(true) // prose again
  expect(out("const model = await agent('fit it')\nreturn agent('judge ' + model)")).toBe(true)
  expect(out("const agentType = 'analysis-verifier'; agent('x', { agentType })")).toBe(false)
  expect(leavesModelOut('agent(j.prompt, j.opts)', pins, { jobs: [{ opts: { model: 'sonnet' } }] })).toBe(false)
  expect(leavesModelOut('agent(j.prompt, j.opts)', pins, { jobs: [{ opts: {} }] })).toBe(true)
})

test('canSpawn and isReport', async () => {
  expect(canSpawn(['Agent', 'Read'])).toBe(true)
  expect(canSpawn(['REPL', 'Poll'])).toBe(true)
  expect(canSpawn(['Read', 'Grep'])).toBe(false)
  expect(isReport('task-notification')).toBe(true)
  expect(isReport('composer')).toBe(false)
  expect(isReport('sdk')).toBe(false)
  expect(isReport('scheduled-trigger')).toBe(false)
})

test('which workflow agents would run on fable', async () => {
  const pins = new Map([
    ['dreamer', 'fable'],
    ['checker', 'sonnet'],
    ['plain', 'inherit'],
  ])
  const under = (parentModel: string) => (subagentType: string, model?: string) =>
    wouldRunOnFable({ subagentType, parentModel, ...(model === undefined ? {} : { model }) }, pins)
  const fableChat = under('claude-fable-5-2')
  const opusChat = under('claude-opus-5-6')

  expect(fableChat('workflow-subagent')).toBe(true)
  expect(fableChat('workflow-subagent', 'inherit')).toBe(true)
  expect(fableChat('workflow-subagent', 'Inherit')).toBe(true)
  expect(fableChat('workflow-subagent', 'haiku')).toBe(false)
  expect(fableChat('plain')).toBe(true)
  expect(fableChat('checker')).toBe(false)
  expect(fableChat('not-seen')).toBe(false) // may set its own model: left alone
  expect(opusChat('dreamer')).toBe(true)
  expect(opusChat('dreamer', 'haiku')).toBe(false)
  expect(opusChat('plain')).toBe(false)
})

test("a project agent replaces the user's agent of its name, model and all", async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on, {
    ...TREE,
    [`${HOME}/agents/one.md`]: agentFile('one', 'opus'),
    [`${HOME}/agents/two.md`]: agentFile('two', 'opus'),
    [`${CWD}/.claude/agents/one.md`]: agentFile('one', 'fable'),
    [`${CWD}/.claude/agents/two.md`]: agentFile('two'),
  })

  const one = await $.tool.call({ ...SPAWN, subagent_type: 'one', effort: 'low' })
  const two = await $.tool.call({ ...SPAWN, subagent_type: 'two', effort: 'low' })

  expect(one.deny).toMatch(/set model/)
  expect(two.deny).toMatch(/set model/)
  expect(world.seen.length).toBe(0)
})

test('agent files are found where the engine finds them, and the same one wins a name clash', async ($, on) => {
  mock.store(on, { enabled: true })
  engine(on, {
    ...TREE,
    '/code/repo/.git/HEAD': 'ref: refs/heads/main',
    '/code/.claude/agents/outside.md': agentFile('outside', 'opus'),
    '/code/repo/.claude/agents/parent.md': agentFile('parent', 'opus'),
    '/code/repo/.claude/agents/clash.md': agentFile('clash', 'opus'),
    [`${CWD}/.claude/agents/clash.md`]: agentFile('clash', 'haiku'),
    '/code/repo/.claude/agents/mine.md': agentFile('mine', 'opus'),
    [`${HOME}/agents/deep/er/mine.md`]: agentFile('mine', 'sonnet'),
    [`${HOME}/agents/a/twin.md`]: agentFile('twin', 'opus'),
    [`${HOME}/agents/b.md`]: agentFile('twin', 'haiku'),
    [`${HOME}/plugins/cache/caveman/agents/crew/scout.md`]: agentFile('scout', 'haiku'),
  })

  const { text } = await $.command.run(command('status'))

  expect(text).toMatch(/: analysis-verifier opus, caveman:cavecrew-reviewer haiku, caveman:crew:scout haiku, clash haiku, mine sonnet, parent opus, twin haiku\./)
})

test('a log that cannot be written does not switch the check off', async ($, on) => {
  on('store.get', (_, e) => {
    if (e.key === 'checks') {
      throw new Error('lock timeout')
    }

    return { value: e.key === 'enabled' ? true : undefined }
  })
  const world = engine(on)

  const bare = await $.tool.call(SPAWN)
  const fable = await $.tool.call({ ...SPAWN, model: 'fable', effort: 'low' })
  await $.agent.spawn(workflowAgent())

  expect(bare.deny).toMatch(/set model and effort/)
  expect(fable.deny).toMatch(/never fable/)
  expect(world.seen.length).toBe(0)
  expect(world.spawned).toEqual(['opus'])
})

test('compacted while another chat had it off: the rules come with the next message', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.submit(typed('one'))
  await $.prompt.compose(compose(['Agent']))

  await $.command.run(command('off'))
  await $.session.compact({ trigger: 'auto', messages: [{ role: 'user', text: 'summary', toolUses: [] }] })
  await $.prompt.compose(compose(['Agent'])) // sent, without the rules
  await $.command.run(command('on'))
  await $.prompt.compose(compose(['Agent'])) // composed for a later request, not sent
  await $.prompt.submit(typed('two'))
  await $.prompt.submit(typed('three'))

  expect(world.notes[1]?.[0]).toMatch(/# Conductor mode/)
  expect(world.notes[2]).toEqual([REMINDER])
})

test('a compaction made ahead of time does not bring the rules again', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })
  await $.prompt.compose(compose(['SomeNewTool']))

  await $.prompt.submit(typed('one'))
  await $.session.compact({ trigger: 'precompute', messages: [{ role: 'user', text: 'summary', toolUses: [] }] })
  await $.prompt.compose(compose(['SomeNewTool']))
  await $.prompt.submit(typed('two'))

  expect(world.notes[0]?.[0]).toMatch(/# Conductor mode/)
  expect(world.notes[1]).toEqual([REMINDER])
})

test('switched on before the first message: the system prompt brings the rules, not the message too', async ($, on) => {
  mock.store(on, { enabled: false })
  const world = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  await $.command.run(command('on'))
  await $.prompt.submit(typed('one'))
  const prompt = await $.prompt.compose(compose(['Agent']))
  await $.prompt.submit(typed('two'))

  expect(prompt.sections.map(s => s.id)).toEqual(['intro', CONDUCTOR_SECTION_ID])
  expect(world.notes).toEqual([[REMINDER], [REMINDER]])
})

test('no system prompt composed at all (--system-prompt): the second message brings the rules, once', async ($, on) => {
  mock.store(on, { enabled: true })
  const world = engine(on)
  await $.session.start({ cwd: '/', surface: 'desktop', isInteractive: true })

  await $.prompt.submit(typed('one'))
  await $.prompt.submit(typed('two'))
  await $.prompt.submit(typed('three'))

  expect(world.notes[0]).toEqual([REMINDER])
  expect(world.notes[1]?.[0]).toMatch(/# Conductor mode/)
  expect(world.notes[2]).toEqual([REMINDER])
})
