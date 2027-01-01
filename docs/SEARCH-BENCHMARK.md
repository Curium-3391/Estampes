# Capability search benchmark

`node scripts/search-bench.mjs dev|holdout|all [--failures] [--json]` measures `search_capabilities` over the built-in modules and the example packages (13 modules, all enabled). It runs offline and gives the same numbers every time.

The cases are in `tests/fixtures/search-bench/`. Each has a language (`zh-TW`, `zh-CN`, `en`, `mixed`), a type, a query and the capabilities that count as right. An empty list means nothing should match.

- **Top-1 / Top-3**: share of positive cases with a right capability first, or in the first three.
- **MRR**: mean of 1/rank of the first right capability (0 when absent).
- **False matches**: share of negative cases that returned anything at all.

`dev` (111 cases) was used to choose the ranking. `holdout` (67 cases) was committed before the ranking changed and run once with the final ranking. Both were written by the same author as the change, who had read the manifests, so the held-out numbers are not an independent user sample. Floors for both are now asserted in `tests/search-quality.test.js`, so a later change that tunes the ranking needs a fresh held-out set.

## Results

| Set | Version | Top-1 | Top-3 | MRR | False matches |
|---|---|---|---|---|---|
| dev | before | 65.8% | 77.2% | 0.736 | 84.4% |
| dev | before + new keywords | 84.8% | 88.6% | 0.881 | 87.5% |
| dev | new ranking, no keywords | 67.1% | 75.9% | 0.720 | 0.0% |
| dev | new ranking + keywords | 91.1% | 94.9% | 0.937 | 3.1% |
| holdout | before | 55.6% | 71.1% | 0.641 | 86.4% |
| holdout | before + new keywords | 75.6% | 86.7% | 0.821 | 90.9% |
| holdout | new ranking, no keywords | 48.9% | 53.3% | 0.511 | 4.5% |
| holdout | new ranking + keywords | 84.4% | 91.1% | 0.878 | 9.1% |

The two parts depend on each other. Keywords alone raise recall but nearly double the share of unrelated queries that show a circuit module in the first three (dev 21.9% to 43.8%). The stricter match rule alone removes the false matches but, on the held-out set, finds less than the old ranking did: **a module without keywords in the user's language is harder to find than before.**

## Ranking choices compared on the dev set

- **Single CJK characters.** Dropping them alone cut false matches to 34.4% but left 15 positives with no result. They now add to a score and never make a match by themselves.
- **Score thresholds.** A fixed minimum of 6 still gave 31.3% false matches and lost 14 positives; a threshold relative to the best hit did nothing for unrelated queries (84.4%).
- **Evidence rule** (chosen): one query word in the id, title, keywords or module name, or two query words anywhere.
- **Normalisation.** Without traditional/simplified folding, Top-1 was about 9 points lower; without unit words, about 4.
- **Embeddings** were not considered: search stays offline, deterministic and free.

## Known failures and limits

- Vocabulary that no manifest carries is not found: 拋物線 (parabola), "resistors" in English, "GBW" and "PM", and regional wording.
- A keyword can contain an everyday word: 放大圖片 (enlarge a picture) matches the circuit simulator through 放大器 (amplifier).
- Words that occur in many descriptions can still match an unrelated request with two of them, or one in a title.
- Traditional/simplified folding is per character. Regional terms (軟體 / 软件) are not mapped.
- Nothing here measures whether a model picks `search_capabilities`, or `compute_module` over `execute_module`, more often. That needs the model experiment in issue #362.
