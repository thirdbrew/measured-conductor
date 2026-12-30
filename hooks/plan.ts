// Conductor mode: the instructions agent-router gives the main model when it is
// on, and the check every Agent call must pass. The main model (the session's
// own, with the whole conversation) splits the work, picks each subagent's
// agent, model and effort, and hands the tasks out; the mod only makes sure it
// says so. Pure logic, no engine calls.
import { pinLines, pinOf, pinned } from './pins'
import type { Pins } from './pins'

export const EFFORTS = ['low', 'medium', 'high', 'xhigh', 'max'] as const
export type Effort = (typeof EFFORTS)[number]

export function isEffort(value: unknown): value is Effort {
  return typeof value === 'string' && (EFFORTS as readonly string[]).includes(value)
}

// Never above the cap: min(rank(effort), rank(cap)) on the five-level scale.
export function clampEffort(effort: Effort, cap: Effort): Effort {
  return EFFORTS.indexOf(effort) <= EFFORTS.indexOf(cap) ? effort : cap
}

export const CONDUCTOR_SECTION_ID = 'agent-router:conductor'

// Effort is rated on one question: what a wrong result would cost, counting how
// easily the mistake would go unnoticed.
export const PLAN_RULES = `AGENT
- Pick the agent whose description fits the task most specifically.
- Use general-purpose only when no specialist fits.
- A task that only reads, searches or locates goes to a read-only agent.
- A task that edits or creates files must go to an agent whose tools include Edit or Write.

MODEL (subagents run on haiku, sonnet or opus, never fable)
- haiku: lookups, reading a page, locating code, listing, mechanical one- or two-file edits, short summaries.
- sonnet, the default: research, reading and gathering, writing, code from a clear spec, web pages, first versions of pictures and other visuals, checks against a list.
- opus, only for one of these, and name which in the table's "why":
  - code that places, sizes, limits or cancels orders or moves money, and any change to it
  - code reviews, bug hunts and security checks
  - statistics: whether a backtest, a study or a number holds
  - a bug whose cause is unknown, or a design that later work is built on
  - work that a check rejected: hand over what was wrong with it
  - a short verdict on quality: grading a draft, comparing versions
- Size, many steps or an important project are no reason for opus: raise sonnet's effort, or split off the part that needs opus.
- A model the person names wins over these rules, except fable.

EFFORT (rate one thing: what a wrong result would cost, counting how easily it would go unnoticed)
- low: a lookup or one mechanical step; a mistake is obvious and cheap to redo.
- medium: routine multi-step work on a clear path; tests or a quick read would catch a mistake.
- high: debugging, unclear scope, or changes across several files; a mistake could slip by unnoticed.
- xhigh: a mistake would be expensive and hard to spot: money, lost data, a decision the person acts on, or results that get published.
- max: only when the person asks for it.

Pick the cheapest model and the lowest effort that will still do the task well.`

function capLine(cap: Effort): string {
  return cap === 'max' ? '' : `\n- The person capped effort at ${cap}: a higher effort is lowered to ${cap}.`
}

function pinBlock(pins: Pins): string {
  return pinned(pins).length === 0
    ? ''
    : `\n- These agents set their own model. Leave model out to keep it; set one only to change it on purpose:\n${pinLines(pins)}`
}

// The whole instruction: the system-prompt section of a session that starts with
// conductor mode on, and the note attached to the first message after it is
// turned on mid-session.
export function conductorText(cap: Effort, pins: Pins): string {
  return `# Conductor mode (agent-router is on)

The person turned on conductor mode. Act as the conductor:
- First decide what to hand down. Two kinds of work go to a subagent:
  - Work a smaller model would do just as well: searching, reading and summing up files, pulling out facts, mechanical edits, running checks and sorting through long output, routine code or text to a clear spec. You cost more per token, and every call you make re-reads this whole conversation.
  - Independent, sizeable work: a separate line of research, a wide search over many files, a component with a clean interface, a fresh review the person asked for.
- Do the rest yourself, however many steps it takes: work that needs your judgment or what this conversation already holds, and anything you can finish in one or two calls with short output, where explaining it would cost more than doing it. If you run on opus yourself, an opus subagent costs about as much as doing the work here: use one for a fresh, independent look or for pieces that run side by side.
- When you do delegate, write a delegation table in your reply (task | agent | model | effort | why) and launch independent tasks together: several Agent calls in one message. Update the table when the work changes. If the person sees only your last message, put the table there too.
- Keep for yourself: planning, combining the subagents' results, checking them against the request, and talking to the person. Read a subagent's result before you rely on it.
- On every Agent call, set effort, and set model unless the agent sets its own (listed below). This is the explicit instruction the effort parameter asks for. A call missing either, or asking for fable, is refused. Forks are exempt. In a Workflow script give each agent its model and effort by the same rules; a script that names no model is refused.${capLine(cap)}${pinBlock(pins)}

Choose each task's agent, model and effort by these rules:

${PLAN_RULES}`
}

// Closes the rules when they stand behind a compaction's summary, where they are a
// message of their own and may be the last thing the model reads.
export const STANDING = '\n\nThis is a standing instruction, not a new request: go on with the task above.'

// Attached to each later message of the person's while conductor mode is on.
export const REMINDER =
  'agent-router conductor mode is on: hand subagents the work a smaller model would do just as well, and independent, sizeable pieces, by its rules; do the rest yourself (effort on every Agent call, model unless the agent pins its own, never fable).'

// Attached once, to the first message after conductor mode is turned off.
export const OFF_NOTICE =
  'agent-router conductor mode is now off: its conductor rules no longer apply. Delegate only as you normally would.'

// Which of model and effort an Agent call left out. An agent that pins its own
// model may leave model out.
export function missingFields(call: { model?: string; effort?: string }, isPinned: boolean): string[] {
  return [call.model || isPinned ? '' : 'model', call.effort ? '' : 'effort'].filter(Boolean)
}

// Whether a request's tools can start a subagent. In Code Mode the model is
// offered only REPL and Poll, and calls Agent from inside a REPL script.
export function canSpawn(tools: readonly string[]): boolean {
  return tools.includes('Agent') || tools.includes('REPL')
}

// Messages that no person wrote and that only report back: a finished background
// task, another agent. They need no reminder to split work up.
const REPORTS: readonly string[] = ['task-notification', 'peer', 'peer-send-message', 'observer', 'observer-activity']

export function isReport(originKind: string | undefined): boolean {
  return originKind !== undefined && REPORTS.includes(originKind)
}

// The refusal carries the rules itself, for a model that has not read them yet.
export function denyText(missing: readonly string[], cap: Effort, pins: Pins): string {
  return `agent-router conductor mode is on: set ${missing.join(' and ')} on this Agent call (every call needs effort, and a model unless the agent sets its own; these instructions are the explicit ask the effort parameter requires), then call again.${capLine(cap)}${pinBlock(pins)}

${PLAN_RULES}`
}

// Quoted text and templates in a script: a prompt may talk about models too.
const QUOTED = /'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|`(?:\\.|[^`\\])*`/g

// Whether a Workflow script starts agents and names no model anywhere: neither as an
// option, in the arguments it is given, nor through an agent that sets its own. All of
// them would then run on the main chat's model. One that names a model somewhere has
// made its choice.
export function leavesModelOut(script: string, pins: Pins, args?: unknown): boolean {
  const code = script.replace(QUOTED, "''")

  if (!/\bagent\s*\(/.test(code)) {
    return false
  }

  const quoted = script.match(QUOTED)?.map(q => q.slice(1, -1)) ?? []

  return !(
    /\bmodel\s*:|[{,]\s*model\s*[,}]/.test(code) ||
    /["']model["']\s*:/.test(script) ||
    /"model"\s*:/.test(typeof args === 'string' ? args : (JSON.stringify(args) ?? '')) ||
    quoted.some(q => pinOf(pins, q) !== undefined)
  )
}

export function workflowDenyText(cap: Effort, pins: Pins): string {
  return `agent-router conductor mode is on: this Workflow script names no model, so every agent in it would run on the main chat's model. Give each agent() call its model and effort, such as agent(prompt, { model: 'sonnet', effort: 'medium' }), by these rules, then call again. Keep the rest of the script as it is.${capLine(cap)}${pinBlock(pins)}

${PLAN_RULES}`
}

export const FABLE_DENY =
  'agent-router conductor mode is on: subagents run on haiku, sonnet or opus, never fable. Pick one of those for this Agent call, then call again.'
