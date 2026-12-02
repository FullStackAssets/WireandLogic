# Prompt eval: tuning the writer prompt against its own rules

The writer prompt in `src/lib/orchestrator/generate.ts` states hard rules (title 60-100 characters, description at most 150, a fixed section order, exactly three pros, cons and FAQ questions, no invented numbers or quotes, and more). This folder holds a loop that checks those rules with code, so a prompt change only ships when the score holds or goes up.

No model grades another model here. Every score comes from `src/lib/orchestrator/eval/checks.ts`, which is plain code with unit tests.

## Pieces

| File | What it is |
|---|---|
| `checks.ts` (in `src/lib/orchestrator/eval/`) | 15 deterministic rule checks, scored on the model's raw output before the schema clamps anything |
| `published-audit.json` | The checks run over every published post (no model calls) |
| `cases.json` | The fixed eval set: 30 real published posts, 20 train and 10 held out. Only titles and source URLs; article text is fetched at run time |
| `corrections.jsonl` | Correction log: posts changed after the bot committed them, as (input, draft, final, diff) rows |
| `results/` | Output of each eval run (gitignored; the workflow uploads it as an artifact) |
| `scripts/prompt-eval/candidate-prompt.ts` | The prompt change under test, written as edits to the production prompt |

## The loop

1. **Find failures.** `npm run eval:audit` (free, offline) or a `train` run of the workflow. Read `corrections.jsonl` for what people actually fix.
2. **Write a candidate.** Edit `scripts/prompt-eval/candidate-prompt.ts`, looking only at train cases.
3. **Gate it.** Add the `run-prompt-eval` label to the PR (or, once the workflow is on `main`, run **Prompt Eval** from the Actions tab with `split: heldout`). The result is posted as a PR comment. Both prompts write a post for each held-out case from the same fetched sources, and `gate.ts` passes the candidate only if its mean score is at least the baseline's, no rule loses more than one case, it fails no more generations, and at least 6 pairs were scored.
4. **Promote by hand.** If the gate passes, copy the candidate into `SYSTEM_PROMPT` in a PR and merge it yourself. Nothing here changes production on its own.

The held-out cases are never used to write candidates. If they are, the gate stops meaning anything; rebuild the set with `build-cases.ts` in a separate PR.

## Cost

Groq free tier. A held-out run is about 20 calls and 130-150K tokens, under the 200K tokens/day the free tier gives `openai/gpt-oss-120b`. Use a separate free Groq account for the `GROQ_EVAL_API_KEY` secret so an eval can't use up the production key's daily quota; without it the workflow falls back to `GROQ_API_KEY`.

## Limits

- The eval rebuilds each post's input from the sources listed on the published post. Production also searches the web, adds YouTube transcripts and related headlines, so eval inputs are close to, not identical to, production inputs.
- Source pages can change or disappear. Both prompts see the same fetched text within a run, so comparisons stay fair, but scores from different days aren't directly comparable.
- The grounding checks catch numbers and long quotes that aren't in the research text. They can't judge whether the writing is good.
