// Agents that set their own model in their definition file ("pins"). The model
// cannot see these in its agent listing, and an explicit model on an Agent call
// overrides them, so the mod reads them and lets such a call leave model out.
// Pure logic, no engine calls.

export type Pins = ReadonlyMap<string, string> // agent type -> its own model, or INHERIT

// What an agent file that names no model comes down to: the parent's model.
export const INHERIT = 'inherit'

function isInherit(model: string | undefined): boolean {
  return model?.toLowerCase() === INHERIT
}

export function isFable(model: string | undefined): boolean {
  return model !== undefined && /fable/i.test(model)
}

// The agent a file defines, or null when the engine takes it for none. One that
// names no model is kept too, as INHERIT: it can replace an agent of its name.
// A plugin's file is an agent whatever it holds, called by its file name unless it
// gives another; any other file must give its name and a description.
export function readPin(text: string, pluginFile?: string): { name: string; model: string } | null {
  const front = text.match(/^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/)?.[1] ?? ''
  const field = (key: string): string | undefined =>
    front.match(new RegExp(`^${key}:[ \\t]*["']?([^"'\\r\\n#]*?)["']?[ \\t]*(?:#.*)?$`, 'm'))?.[1]?.trim() || undefined
  const name = field('name') ?? pluginFile?.replace(/\.md$/i, '')

  if (name === undefined || (pluginFile === undefined && !/^description:/m.test(front))) {
    return null
  }

  const model = field('model') ?? INHERIT

  return { name, model: isInherit(model) ? INHERIT : model }
}

// The model a call may leave out for this agent: its own, unless that is the
// parent's or Fable.
export function pinOf(pins: Pins, agent: string): string | undefined {
  const model = pins.get(agent)

  return model === INHERIT || isFable(model) ? undefined : model
}

// The built-in agents that name no model of their own (tried 2026-12-26, 2.1.358).
const INHERITING: readonly string[] = ['workflow-subagent', 'general-purpose', 'claude', 'Plan']

// Whether a Workflow script's agent would run on Fable. An agent whose definition
// the mod has not seen (one given by --agents or --add-dir, say) may set a model of
// its own, so it is left alone.
export function wouldRunOnFable(spawn: { model?: string; subagentType: string; parentModel: string }, pins: Pins): boolean {
  const model = spawn.model ?? pins.get(spawn.subagentType) ?? (INHERITING.includes(spawn.subagentType) ? INHERIT : undefined)

  return isFable(isInherit(model) ? spawn.parentModel : model)
}

// `caveman@caveman` -> `caveman`: the prefix of the plugin's agent types.
export function pluginNameOf(installKey: string): string {
  return installKey.split('@')[0] ?? installKey
}

// The agents that set their own model, by name.
export function pinned(pins: Pins): [agent: string, model: string][] {
  return [...pins].filter(([agent]) => pinOf(pins, agent) !== undefined).sort(([a], [b]) => a.localeCompare(b))
}

export function pinLines(pins: Pins): string {
  return pinned(pins)
    .map(([agent, model]) => `  - ${agent}: ${model}`)
    .join('\n')
}

// The folders above `dir`, nearest first.
export function above(dir: string): string[] {
  const parent = dir.replace(/[\\/]+[^\\/]*$/, '')

  return parent === dir ? [] : [parent, ...above(parent)]
}
