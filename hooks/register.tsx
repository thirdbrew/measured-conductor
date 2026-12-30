import type { EngineInterface, Register } from 'claude-code'

import {
  CONDUCTOR_SECTION_ID,
  EFFORTS,
  FABLE_DENY,
  OFF_NOTICE,
  REMINDER,
  STANDING,
  canSpawn,
  clampEffort,
  conductorText,
  denyText,
  isEffort,
  isReport,
  leavesModelOut,
  missingFields,
  workflowDenyText,
} from './plan'
import type { Effort } from './plan'
import { above, isFable, pinOf, pinned, pluginNameOf, readPin, wouldRunOnFable } from './pins'
import type { Pins } from './pins'

const COMMAND = 'agent-router'
const LOG_SIZE = 20
const LOG_TRIES = 25
const OLD_SECTION_IDS = ['agent-router:plan'] // 0.2.x's section, dropped if a hook above still sends it

// One checked Agent call, kept in $.store across sessions. ('log' held the
// old Haiku router's decisions and is no longer read.)
type Check = {
  at: string
  agent: string
  model?: string
  effort?: string
  outcome: 'passed' | 'capped' | 'refused'
  note: string
}

async function isOn($: EngineInterface): Promise<boolean> {
  return (await $.store.get('enabled')) === true
}

async function capOf($: EngineInterface): Promise<Effort> {
  const cap = await $.store.get('cap')

  return isEffort(cap) ? cap : 'max'
}

// Whether this session runs in Code Mode, where the model is offered REPL and
// calls the other tools from inside a script.
async function isCodeMode($: EngineInterface): Promise<boolean> {
  try {
    return (await $.tool.list()).some(tool => tool.name === 'REPL')
  } catch {
    return false // then the rules come with the second message, as before 0.4.2
  }
}

// Calls launched together are checked at the same time, here and in other open
// chats, so each write holds only if nobody wrote since the read; else it retries.
// It never throws: a log that cannot be written must not switch the check off.
async function remember($: EngineInterface, check: Omit<Check, 'at'>): Promise<void> {
  try {
    const at = new Date(await $.clock.now()).toISOString()

    for (let attempt = 0; attempt < LOG_TRIES; attempt++) {
      const { value, version } = await $.store.get('checks', { isVersioned: true })
      const checks = (value as Check[] | undefined) ?? []
      const { isSet } = await $.store.set('checks', [...checks, { at, ...check }].slice(-LOG_SIZE), { ifVersion: version })

      if (isSet) {
        return
      }
    }
  } catch {
    // this entry is lost
  }
}

// Every `.md` agent definition in `dir` and the folders in it, as the engine takes
// them: in name order, the last of a name wins. `plugin` is the prefix of a plugin's
// agents, to which each folder adds its own name. `depth` bounds the folders entered;
// behind a link only one more, since it can lead anywhere, back up included.
async function readAgentDir($: EngineInterface, dir: string, pins: Map<string, string>, plugin?: string, depth = 6): Promise<void> {
  let entries

  try {
    entries = await $.fs.list(dir)
  } catch {
    return // no such folder
  }

  for (const { name, kind } of [...entries].sort((a, b) => (a.name < b.name ? -1 : 1))) {
    const path = `${dir}/${name}`

    if (!name.toLowerCase().endsWith('.md')) {
      if (kind !== 'file' && depth > 0) {
        await readAgentDir($, path, pins, plugin && `${plugin}${name}:`, kind === 'dir' ? depth - 1 : Math.min(depth - 1, 1))
      }

      continue
    }

    try {
      const pin = readPin(String(await $.fs.read(path)), plugin && name)

      if (pin) {
        pins.set((plugin ?? '') + pin.name, pin.model)
      }
    } catch {
      // unreadable file: no pin
    }
  }
}

// The folders above the working one whose .claude/agents count, farthest first: up
// to the top of its repository, or outside one up to the home folder, itself left out.
async function foldersAbove($: EngineInterface, cwd: string, home: string | undefined): Promise<string[]> {
  const same = (path: string) => path.replace(/\\/g, '/').toLowerCase()
  const found: string[] = []

  for (const dir of [cwd, ...above(cwd)]) {
    if (home !== undefined && same(dir) === same(home)) {
      break
    }

    found.unshift(dir)

    if (await $.fs.exists(`${dir}/.git`).catch(() => false)) {
      break
    }
  }

  return found.filter(dir => dir !== cwd)
}

// Whether settings switch an installed plugin off; its agents are not offered then.
async function pluginSwitches($: EngineInterface): Promise<Record<string, unknown>> {
  try {
    return ((await $.settings.read({ key: 'enabledPlugins' })) as Record<string, unknown> | undefined) ?? {}
  } catch {
    return {}
  }
}

// The model of every agent whose file the mod can find, a later place winning a name
// clash as in the engine (tried 2026-12-26, 2.1.352 and 2.1.358): each installed
// plugin's agents/ folder (unless the plugin is switched off), .claude/agents of the
// folders above the project, the user's ~/.claude/agents, the project's own. An agent
// found in none of them is treated as unpinned: its calls must set a model.
async function loadPins($: EngineInterface): Promise<Pins> {
  const pins = new Map<string, string>()
  const home = (await $.env.get('USERPROFILE')) ?? (await $.env.get('HOME'))
  const cwd = await $.session.cwd()
  const config = (await $.env.get('CLAUDE_CONFIG_DIR')) ?? (home ? `${home}/.claude` : undefined)

  if (config) {
    const switches = await pluginSwitches($)

    try {
      const installed = JSON.parse(String(await $.fs.read(`${config}/plugins/installed_plugins.json`))) as {
        plugins?: Record<string, { installPath?: unknown }[]>
      }

      for (const [key, installs] of Object.entries(installed.plugins ?? {})) {
        if (switches[key] === false) {
          continue
        }

        for (const install of installs) {
          if (typeof install.installPath === 'string') {
            await readAgentDir($, `${install.installPath}/agents`, pins, `${pluginNameOf(key)}:`)
          }
        }
      }
    } catch {
      // no plugin list: plugin agents count as unpinned
    }
  }

  for (const dir of await foldersAbove($, cwd, home)) {
    await readAgentDir($, `${dir}/.claude/agents`, pins)
  }

  if (config) {
    await readAgentDir($, `${config}/agents`, pins)
  }

  await readAgentDir($, `${cwd}/.claude/agents`, pins)

  return pins
}

// Read once per load of the mod (a new session or a reload).
type PinCache = { pins: Pins | null }

async function pinsOf($: EngineInterface, cache: PinCache): Promise<Pins> {
  cache.pins ??= await loadPins($)

  return cache.pins
}

function showStatus($: EngineInterface, isEnabled: boolean): void {
  $.ui.status(isEnabled ? 'agent-router: conductor on' : undefined)
}

const ON_TEXT =
  'Conductor mode ON: the main model hands subagents on opus, sonnet or haiku the work a smaller model would do just as well, and independent, sizeable pieces, by the plan rules. Takes effect with your next message.'
const OFF_TEXT = 'Conductor mode OFF: the main model works as usual, and subagents run exactly as it asks.'

// The one switch, shared by the band button and /agent-router on|off. The
// setting lives in $.store, so it holds across sessions.
async function setEnabled($: EngineInterface, isEnabled: boolean): Promise<string> {
  await $.store.set('enabled', isEnabled)
  showStatus($, isEnabled)
  $.ui.invalidate('ui.render') // redraw the band

  return isEnabled ? ON_TEXT : OFF_TEXT
}

async function pressConductor($: EngineInterface, isEnabled: boolean): Promise<void> {
  $.ui.toast(await setEnabled($, isEnabled))
}

function line(c: Check): string {
  const when = c.at.slice(0, 16).replace('T', ' ')

  return `${when} UTC  ${c.agent} | ${c.model ?? '-'} | ${c.effort ?? '-'}  ${c.outcome}${c.note ? ` (${c.note})` : ''}`
}

const USAGE = [
  '/agent-router on       conductor mode: the main model splits work into subagent tasks, by the plan rules',
  '/agent-router off      the main model works as usual; subagents run exactly as it asks',
  '/agent-router status   on/off, effort cap, pinned agents, last checked calls',
  '/agent-router cap <low|medium|high|xhigh|max>   highest effort a subagent may run at',
  'The "Conductor" button above the prompt box does the same as on/off.',
].join('\n')

export const register: Register = on => {
  const cache: PinCache = { pins: null }
  // What this session's main model was last told: by its system prompt at the
  // start, or by a note on a message after a switch mid-session.
  let told: 'on' | 'off' = 'off'
  // Where it was told so; 'prompt' is an expectation, checked against `prompt`.
  let toldBy: 'prompt' | 'note' = 'prompt'
  // The system prompt this thread was sent. The engine composes one for every
  // message but sends only a new thread's first, so only that one counts:
  // 'due' (not composed yet), 'asked' (still not, though a message has gone out),
  // then 'rules' or 'bare'; 'old' in a resumed session, which keeps its own.
  let prompt: 'due' | 'asked' | 'rules' | 'bare' | 'old' = 'old'

  on('session.start', async ($, e, next) => {
    await $.command.register({
      name: COMMAND,
      description: 'Conductor mode: on | off | status | cap <level>',
    })
    const isOnNow = await isOn($)
    // A new session's system prompt carries the section when on. A resumed one
    // (or a reload) keeps the prompt it was first sent, which may predate a
    // switch: count it as not told, so the first message carries the rules.
    const isFresh = (await $.session.turns()) === 0
    told = isOnNow && isFresh ? 'on' : 'off'
    toldBy = 'prompt'
    prompt = isFresh ? 'due' : 'old'
    showStatus($, isOnNow)

    return next(e)
  })

  // The conductor instructions, in the system prompt of every thread that can
  // spawn subagents. A thread's system prompt is fixed once sent, so this
  // reaches new sessions (and a session after compaction); prompt.submit below
  // covers a switch mid-session.
  on('prompt.compose', async ($, e, next) => {
    const composed = await next(e)

    // An analysis render (/context) is never sent.
    const isSent = (prompt === 'due' || prompt === 'asked') && !e.traits.includes('analysis')

    if (isSent) {
      prompt = 'bare' // until the section is really built
    }

    if (isSent && toldBy === 'note') {
      return composed // Code Mode: the first message brought the rules already
    }

    if (!canSpawn(e.tools) || !(await isOn($))) {
      return composed
    }

    const section = {
      id: CONDUCTOR_SECTION_ID,
      text: conductorText(await capOf($), await pinsOf($, cache)),
      scope: 'session' as const,
    }
    const ids = [CONDUCTOR_SECTION_ID, ...OLD_SECTION_IDS]

    if (isSent) {
      prompt = 'rules'
    }

    return { sections: [...composed.sections.filter(s => !ids.includes(s.id)), section] }
  }).catch(($, e, next) => next(e)) // a failure here leaves the prompt as core built it

  // /clear begins a new conversation in the same session, without a session.start.
  on('session.end', async ($, e, next) => {
    if (e.reason === 'clear') {
      told = (await isOn($)) ? 'on' : 'off'
      toldBy = 'prompt'
      prompt = 'due'
    }

    return next(e)
  }).catch(($, e, next) => next(e))

  // A compaction drops the notes and builds the system prompt anew, so the rules
  // are expected there again. One made ahead of time (precompute) drops nothing yet.
  on('session.compact', async ($, e, next) => {
    const compacted = await next(e)

    if (e.agentId !== undefined || e.trigger === 'precompute' || compacted.skip !== undefined) {
      return compacted
    }

    toldBy = 'prompt'
    prompt = 'due'

    try {
      if (!(await isCodeMode($)) || !(await isOn($))) {
        return compacted
      }

      // In Code Mode the app builds no system prompt with the rules in it, and after
      // a compaction in the middle of a turn no message of the person's follows
      // either: the rules go in right behind the summary.
      const rules = { role: 'user' as const, text: conductorText(await capOf($), await pinsOf($, cache)) + STANDING, toolUses: [] }
      const [summary, ...kept] = compacted.messages
      told = 'on'
      toldBy = 'note'

      return { ...compacted, messages: summary ? [summary, rules, ...kept] : [rules] }
    } catch {
      return compacted // then the next message brings them
    }
  })

  // Mid-session switches: the first message after turning it on carries the
  // whole instruction, the first after turning it off says so, and every other
  // message of the person's while it is on carries a one-line reminder. Rules
  // that should be in the system prompt and are not go with the next message.
  // In Code Mode the first message brings them itself: the desktop app never
  // asks a mod for its section there (2.1.358; in a terminal it does).
  on('prompt.submit', async ($, e, next) => {
    if (e.command) {
      return next(e) // a slash command, such as /agent-router itself
    }

    const isOnNow = await isOn($)

    if (prompt === 'due') {
      if (isOnNow && toldBy !== 'note') {
        // Outside Code Mode the prompt about to be composed brings the rules.
        told = (await isCodeMode($)) ? 'off' : 'on'
      }
      prompt = 'asked'
    } else if (prompt === 'asked') {
      prompt = 'bare' // none was composed
    }

    const isMissing = told === 'on' && toldBy === 'prompt' && prompt === 'bare'
    let note: string | undefined

    if (isOnNow && (told === 'off' || isMissing)) {
      note = conductorText(await capOf($), await pinsOf($, cache))
      toldBy = 'note'
    } else if (!isOnNow && told === 'on') {
      note = OFF_NOTICE
    } else if (isOnNow && !isReport(e.origin.kind)) {
      note = REMINDER
    }

    told = isOnNow ? 'on' : 'off'

    return note ? next({ ...e, context: [...(e.context ?? []), note] }) : next(e)
  }).catch(($, e, next) => next(e))

  // The gate: every Agent call states its effort and, unless the agent pins its
  // own, its model; never fable; the cap holds. Nothing re-picks: the choice is
  // the main model's, made with the whole conversation.
  on('tool.call', { tool: 'Agent' }, async ($, e, next) => {
    if (!(await isOn($)) || e.subagent_type === 'fork') {
      return next(e)
    }

    const agent = e.subagent_type ?? 'general-purpose'

    if (isFable(e.model)) {
      await remember($, { agent, model: e.model, effort: e.effort, outcome: 'refused', note: 'fable' })

      return { deny: FABLE_DENY }
    }

    const cap = await capOf($)
    const pins = await pinsOf($, cache)
    const pin = pinOf(pins, agent)

    if (!e.effort || (!e.model && pin === undefined)) {
      const missing = missingFields(e, pin !== undefined)
      await remember($, { agent, model: e.model, effort: e.effort, outcome: 'refused', note: `no ${missing.join(' or ')}` })

      return { deny: denyText(missing, cap, pins) }
    }

    const model = e.model ?? `${pin} (own)`
    const effort = clampEffort(e.effort, cap)
    const isCapped = effort !== e.effort
    const notes = [
      isCapped ? `asked ${e.effort}` : '',
      e.model && pin !== undefined && e.model !== pin ? `over its own ${pin}` : '',
    ].filter(Boolean)
    await remember($, { agent, model, effort, outcome: isCapped ? 'capped' : 'passed', note: notes.join('; ') })
    $.ui.toast(`agent-router: ${agent} | ${model} | ${effort}`)

    return next(isCapped ? { ...e, effort } : e)
  }).catch(($, e, next) => next(e)) // any failure: run the spawn exactly as asked

  // A Workflow script starts its agents without an Agent call, so the gate above
  // never sees them. A script that names no model at all is refused once, before
  // anything runs: its agents would all take the main chat's model unnoticed. A
  // resumed run goes on as it began, and a saved workflow (`name`) is left alone.
  on('tool.call', { tool: 'Workflow' }, async ($, e, next) => {
    if (!(await isOn($)) || e.resumeFromRunId) {
      return next(e)
    }

    const script = e.scriptPath ? String(await $.fs.read(e.scriptPath)) : e.script
    const pins = await pinsOf($, cache)

    if (!script || !leavesModelOut(script, pins, e.args)) {
      return next(e)
    }

    await remember($, { agent: 'Workflow', outcome: 'refused', note: 'no model in the script' })

    return { deny: workflowDenyText(await capOf($), pins) }
  }).catch(($, e, next) => next(e))

  // Of the agents a script does start, one that would run on Fable is moved to
  // opus; everything else about them is the script's.
  on('agent.spawn', async ($, e, next) => {
    if (e.workflow === undefined || e.resume !== undefined || !(await isOn($))) {
      return next(e)
    }

    if (!wouldRunOnFable(e, await pinsOf($, cache))) {
      return next(e)
    }

    await remember($, { agent: e.subagentType, model: 'opus', outcome: 'capped', note: 'workflow agent, was fable' })

    return next({ ...e, model: 'opus' })
  }).catch(($, e, next) => next(e))

  // The button, beside whatever other mods draw in the band above the prompt
  // box, in one row that wraps. No hint: the status line says when it is on.
  on('ui.render', { component: 'AbovePrompt' }, async ($, e, next) => {
    const below = await next(e)

    if (e.props.hasSurvey) {
      return below
    }

    const isOnNow = await isOn($)
    const { Box, Button } = $.ui.resolve(e)

    return (
      <Box flexDirection="row" flexWrap="wrap" columnGap={1}>
        {below}
        <Button
          key="agent-router"
          label={isOnNow ? '♪ Conductor: ON' : '♪ Conductor'}
          {...(isOnNow ? { variant: 'primary' as const } : {})}
          onPress={() => pressConductor($, !isOnNow)}
        />
      </Box>
    )
  })

  on('command.run', { command: COMMAND }, async ($, e) => {
    const [verb = '', arg = ''] = e.args.trim().toLowerCase().split(/\s+/)

    if (verb === 'on' || verb === 'off') {
      return { text: await setEnabled($, verb === 'on') }
    }

    if (verb === 'cap') {
      if (!isEffort(arg)) {
        return { text: `Cap must be one of: ${EFFORTS.join(', ')}.` }
      }

      await $.store.set('cap', arg)

      return { text: `agent-router effort cap: ${arg}.` }
    }

    if (verb === '' || verb === 'status') {
      const checks = ((await $.store.get('checks')) as Check[] | undefined) ?? []
      const recent = checks.slice(-5).map(line)
      const pins = pinned(await pinsOf($, cache)).map(([agent, model]) => `${agent} ${model}`)

      return {
        text: [
          `Conductor mode is ${(await isOn($)) ? 'ON' : 'OFF'}; effort cap ${await capOf($)}.`,
          `Agents that keep their own model when a call leaves model out: ${pins.length ? pins.join(', ') : 'none found'}.`,
          recent.length ? `Last checked calls:\n${recent.join('\n')}` : 'No calls checked yet.',
          '',
          USAGE,
        ].join('\n'),
      }
    }

    return { text: USAGE }
  })
}
