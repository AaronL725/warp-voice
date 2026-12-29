# warp-voice

Magpie provider for Warp Voice (Wispr Flow). Requires Bun. No build step.

```sh
magpie plugin add https://github.com/AaronL725/warp-voice
magpie plugin login warp-voice 1
```

In Parler, select Custom, your Magpie HTTPS URL ending in `/v1`, the gateway key and `warp-voice/wispr`. Use Auto or `zh-CN` for Simplified Chinese.

`POST /v1/audio/transcriptions` accepts multipart WAV up to 32 MiB. Parler sends mono 16 kHz PCM16 after recording and waits 120 s including upload. Above 60 s, the plugin splits mono PCM16 near pauses and returns one ordered `text` field. Each segment uses a Voice request. A slow or failed attempt can use one more. Set `WARP_VOICE_HEDGE=off` to disable backups.

`bun install --frozen-lockfile` and `bun run check` run the development checks.
