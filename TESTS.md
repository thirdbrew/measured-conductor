# Tests of the rules

The bars were written before each run. The test cases of the first part describe my own work, so they are not published. That also means you cannot repeat it from this repository.

## Which model gets which work (0.4.3, December 30, 2026)

22 made-up tasks, 3 runs each. The model saw the rules and one task, and chose agent, model and effort. Nothing was carried out. The model that chose was the main chat's, Opus 5.6. The tasks were written along with the rules and cover the kinds of work the rules name, so a high score was to be expected. The older rules are the comparison that counts.

| Bar | 0.4.2 rules | 0.4.3 rules |
|---|---|---|
| Opus work goes to Opus (at least 22 of 24) | 9 of 24 | 24 of 24 |
| Sonnet work goes to Sonnet (at least 27 of 30) | 30 of 30 | 30 of 30 |
| Haiku work goes to Haiku (at least 9 of 12) | 12 of 12 | 12 of 12 |
| Opus work that went to Haiku (0) | 2 | 0 |
| Work that writes files given to an agent that can only read (0) | 0 | 0 |

Three of the misses with the 0.4.2 rules were replies that could not be read.

This does not show that the new rules save anything. They send more work to Opus here, not less. In real chats the older rules also gave Opus ordinary work, with reasons such as "separate piece". The new rules ask for the reason by name. Whether that helps, only real use can show.

## Keeping long output out of the main chat (December 30, 2026): not shipped

In four days, 595 tool results of over 16,000 characters had gone into my main chats, and every later call reads them again. Two extra lines in the rules were tried against that, in the real program with Opus 5.6 at high effort. There were three small jobs in a made-up folder: find reversed decisions in long meeting notes, find the cause of a failure in a log, fix a bug in a long file.

| Run | Rules | Solved | Growth of the main chat, tokens | Mean cost per job |
|---|---|---|---|---|
| 1 | without the line | 9 of 9 | 20,814 | $0.155 |
| 1 | "let a subagent read long text" | 9 of 9 | 20,767 | $0.228 |
| 2 | without the line | 12 of 12 | 18,973 | $0.114 |
| 2 | "search first, print only what you need" | 12 of 12 | 16,567 | $0.151 |
| 3 | without the line | 12 of 12 | 17,882 | $0.082 |
| 3 | "search first, print only what you need" | 12 of 12 | 17,028 | $0.091 |

Growth is the sum of the medians of the three jobs.

The first line failed. It sent a subagent into notes that the model would otherwise have searched. That job then cost about 2.8 times as much, and the main chat grew by twice as much.

The second line had to cut the growth by 10% without costing more. Run 2 was not fair on cost, because only the older prompt was still in the cache. In run 3 both were. The line cut 5% and cost slightly more, so it was dropped.

These jobs are short. Long chats, where the large results came from, are not covered.

## The mod itself

- 48 unit tests, among them every order of on, off, message, compaction and `/clear` up to a fixed length.
- 21 checks that drive the real `claude` program against a fake model, on 2.1.352 and 2.1.358.
- One real session in a terminal: the rules came with the first message, came back after a compaction, and came back after `/clear`.
