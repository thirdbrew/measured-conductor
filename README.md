# Measured Conductor

A mod for Claude Code. It makes the main model hand suitable work to subagents on cheaper models, and it stops subagents from quietly running on the expensive one. It comes with a script that estimates from your own transcripts whether that saves anything.

## What it saves

**In my own chats: about 11% of all use, at list prices, over four days (December 27 to 30, 2026).** That is one person's use and an estimate at the high end. It assumes the main chat would have made the same calls, and that nothing would have been delegated without the mod. It says nothing about whether the cheaper models' work was as good. Nearly all of it was measured before 0.4.3, the version here.

The saving came from Sonnet and Haiku. Subagents on Opus saved nothing: if the main chat runs on Opus too, they cost about as much as doing the work there. So the rules now keep Opus for a short list of work.

Check it on your own chats:

```sh
git clone https://github.com/thirdbrew/measured-conductor && cd measured-conductor
python3 tools/cost.py              # the last 7 days
python3 tools/cost.py 2026-12-24   # since a date
```

It reads the transcripts on your computer, sends nothing and changes nothing. It counts only chats in which this mod was on, so use the mod for a few days first. The weights are list prices, because the formula behind the plans' usage limits is not published.

## What it does

- **Rules.** While it is on, each chat gets rules for what to hand down, and which agent, model and effort to pick. Sonnet is the default. Haiku does lookups and small mechanical edits. Opus is for code that moves money, reviews and security, statistics, bugs of unknown cause, designs that others build on, work a check rejected, and short verdicts on quality.
- **A gate on each subagent.** A call without an effort is refused, and so is one without a model, unless the agent's own file sets one. The refusal carries the rules, so Claude corrects the call by itself.
- **A gate on Workflow scripts.** A script that names no model anywhere is refused. All its agents would run on the main chat's model. A script that names one for some of its agents passes.
- **Rules that stay.** They come back after a compaction and after `/clear`.
- **Never Fable** for a subagent. The mod does not touch the model of the main chat.

## Install

```sh
claude plugin marketplace add thirdbrew/measured-conductor
claude plugin install agent-router@measured-conductor
```

Open a new chat. The mod is off until you click **♪ Conductor** above the prompt box, or type `/agent-router on`. In a new chat in the desktop app the button shows after your first message.

```
/agent-router on | off
/agent-router status                             on or off, the cap, the last 5 checked calls
/agent-router cap <low|medium|high|xhigh|max>    the highest effort a subagent may use
```

The setting holds for all your chats. To remove the mod: `claude plugin uninstall agent-router@measured-conductor`.

## What the tests showed

The model rules of this version had to pass bars that were written down before the run. [TESTS.md](TESTS.md) has the numbers, including what failed:

- With the older rules, only 9 of 24 runs of work meant for Opus went to Opus. With the current ones, 24 of 24. Sonnet and Haiku work was already sent to the right model.
- Two attempts to keep long output out of the main chat did not ship. One more than doubled the cost of the job it was meant to help.
- Not shown yet: that the current rules save more than the older ones.

## Limits

- The saving gets smaller if your chats compact early. My main chats run to about 370,000 tokens before they compact. With a limit of 167,000 the same data gives about 3% instead of 11%.
- Run on macOS only, with Claude Code 2.1.352 and 2.1.358. Not tried on Windows or Linux.
- The rules take up room in each chat, about 1,500 tokens, and each later message carries a reminder of one line.
- The gates have exceptions. A fork is never checked. A saved or resumed Workflow is not checked for a model. Agents that a Workflow script starts are not checked one by one, and the effort cap does not reach them. One that would run on Fable is moved to Opus without a word, unless the mod can't find its definition.
- An agent defined outside the usual folders counts as one without a model of its own.
- If something inside the mod fails, the call runs as asked.

## What it reads

The agent files and the plugin list in your Claude folder, your project and the folders above it, to see which agents set their own model, and the Workflow script that is about to run. It sends nothing. Its setting and its last 20 checked calls are kept by Claude Code on your computer.

## Similar projects

[agenting](https://github.com/furkanzt/claude-agenting) checks every agent in a Workflow and can ask you to approve the plan. [conductor](https://github.com/phlurblepoot/ClaudeConductorMod) runs whole projects from a written plan. This one is smaller: rules, two gates, and a way to measure.

## Development

`claude plugin test .` runs 48 tests in about 20 seconds. The rules are in [hooks/plan.ts](hooks/plan.ts), the hooks in [hooks/register.tsx](hooks/register.tsx).

MIT license.
