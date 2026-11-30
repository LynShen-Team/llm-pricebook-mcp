# Bundled snapshot

`snapshot.json` is a copy of the [LLM API Prices](https://github.com/LynShen-Team/ai-almanac/tree/main/prices) dataset
(`v1/models.json`, with the display-only `converted` blocks removed). The server uses it only when the live file
cannot be fetched. Refresh it with `npm run update-snapshot`.

Data licence: [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) —
Data: LLM API Prices, https://github.com/LynShen-Team/ai-almanac/tree/main/prices
