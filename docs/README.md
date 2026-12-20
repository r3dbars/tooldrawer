# ToolDrawer docs

Start with [AGENTS.md](../AGENTS.md) for the rules and the most common tasks. This page lists every guide in `docs/`.

## Build a tool

| Doc | Use it for |
| --- | --- |
| [New tool playbook](new-tool-playbook.md) | A new model, from first test to shipped tool |
| [Design philosophy](app-design.md) | Anything people see, hear or interact with |
| [Component guide](component-guide.md) | Reusing controls before adding one |
| [Tool quality checklist](tool-quality.md) | Checks before handoff |
| [MCP tools](mcp-tools.md) | Adding or changing an MCP tool or chat panel |
| [Agent CLI](agent-cli.md) | The `tooldrawer` CLI and local stdio MCP package |

## Models

| Doc | Use it for |
| --- | --- |
| [Model delivery](model-delivery.md) | Pinning, hosting, caching and fallback of model files |
| [Model compression](model-compression.md) | Shrinking a model's download |
| [Local runtime](local-runtime-plan.md) | Running models on GPU or CPU, desktop or phone |
| [Model benchmarks](model-benchmarks.md) | The local model scorecard |
| [Model benchmark audit](model-benchmark-audit.md) | Why a model can score well and still give a bad result |

## Testing

| Doc | Use it for |
| --- | --- |
| [Browser QA](browser-qa.md) | Reproducing bugs and browser test runs |
| [Sample checks](sample-checks.md) | Checking built-in samples and their exports |
| [Surface parity](parity.md) | Proving the website, chat panel, CLI and local MCP give the same result |
| [Device QA](device-qa.md) | Physical phones |
| [QA fleet](qa-fleet.md) | Running QA on several computers |
| [Host acceptance](host-acceptance.md) | Signed-in checks in Claude, ChatGPT and Grok Bot |
| [Directory acceptance](directory-acceptance.md) | Checks for the focused directory edition |
| [Voice verification](voice-verification.md) | Read Aloud field audit and release checklist |

## Reporting

| Doc | Use it for |
| --- | --- |
| [Telemetry](telemetry.md) | Rules for reports, reporting levels and switches |
| [Telemetry reference](telemetry-reference.md) | Event catalog, error vocabulary, dashboards and runbooks |

## Distribution

| Doc | Use it for |
| --- | --- |
| [Directory submission](connector-submission.md) | Claude and ChatGPT directory submissions |
| [Distribution](distribution.md) | Registry, npm, GitHub and other directories |
| [Listing drafts](listings/README.md) | Copy and install links for MCP directories |
| [Demos and onboarding](demos/README.md) | Storyboards, walkthrough scripts and listing copy |
| [Private YouTube caption origin](caption-origin.md) | Running a dedicated caption reader for YouTube Transcript |

## Product research

| Doc | Use it for |
| --- | --- |
| [Open-model strategy](open-model-strategy.md) | The Free Local vs. Pro thesis and how Pro models graduate to free on-device |
| [Local outcomes](local-outcomes.md) | What people should be able to finish in chat |
| [First ten experiences](first-ten.md) | Proposed review order for the first ten tools |
| [Search measurement](search-measurement.md) | Measuring whether people find tools without knowing their names |
| [Search audit](search-audit.md) | The December 2026 discovery audit |
| [Vision and findings](VISION-AND-FINDINGS.md) | Earlier product thesis and MCP App and WebGPU findings |
