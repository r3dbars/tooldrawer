Docs: https://tooldrawer.app/docs

Website: https://tooldrawer.app/?via=docker

ToolDrawer opens eleven tools in chat. Files chosen in a tool are processed on the person's device. No account or API key.

| Tool | Hosted call |
| --- | --- |
| Text to Speech | `read_aloud` |
| Speech to Text | `transcribe_audio` |
| Background Remover | `cutout` |
| Clean Up Audio | `clean_audio` |
| Image Upscaler | `upscale` |
| Remove Fillers & Pauses | `edit_video` |
| Add Captions | `add_captions` |
| Reframe Video | `reframe_video` |
| Find Video Moments | `find_moments` |
| Identify Speakers | `identify_speakers` |
| Remove Background Music | `remove_music` |

`find_tool` and `open_tool` help an assistant pick and open a tool. `tools.json` is `[]`, as for other remote servers; the server answers `tools/list` without auth.
