# ToolDrawer guides

[Try a tool](https://tooldrawer.app/) · [Get help](../SUPPORT.md) · [Make your first change](../CONTRIBUTING.md)

## Where should I start?

| I want to… | Read this first |
| --- | --- |
| Check what I saved | [Sample walkthroughs](sample-checks.md) |
| Give my assistant access | [Choose a server](../llms-install.md) and [copy the setup for my client](listings/install-links.md#links-by-client) |
| Cut words out of a video | [Remove Fillers & Pauses: steps, limits and model sources](edit-video.md) |
| Make a wide video vertical | [Reframe Video: steps, limits and model sources](reframe-video.md) |
| Work with files in a script | [Commands, schemas and exit codes](agent-cli.md) |
| Understand what stays local | [Follow a voice memo through the code](architecture.md) |
| Try a change on my computer | [Fork and run the app](../CONTRIBUTING.md#make-a-change) |
| Suggest a model | [Describe the job](https://github.com/r3dbars/tooldrawer/issues/new?template=idea.yml) and [read the design philosophy](app-design.md) |

## Find the code

The [Worker](../src/worker/index.js) handles web and MCP requests. The [browser tools](../src/tools/) share [interface components](../src/ui/). The [Node package](../packages/tooldrawer/) ships separately. The [test suite](../tests/) includes [browser scenarios](../tests/qa/).

The [live catalog](https://tooldrawer.app/health) shows what ships today. Older experiments, submission drafts and benchmark tables include tools that have since left the catalog.

## Build a tool

| Doc | Use it for |
| --- | --- |
| [New tool playbook](new-tool-playbook.md) | A new model, from first test to shipped tool |
| [Design philosophy](app-design.md) | [Seven product rules](app-design.md#agent-first-product-rules) for people and agents, plus guidance on the interface |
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

## Maintainer references and listing drafts

| Doc | Use it for |
| --- | --- |
| [Directory submission](connector-submission.md) | Claude and ChatGPT directory submissions |
| [Distribution](distribution.md) | Registry, npm, GitHub and other directories |
| [ToolDrawer 0.9.0](release-notes/next-package.md) | Package changes and guidance for upgrading |
| [Listing drafts](listings/README.md) | Copy and install links for MCP directories |
| [Demos and onboarding](demos/README.md) | Storyboards, walkthrough scripts and listing copy |
| [Release and acceptance proofs](proofs.md) | What an end-to-end check covers |

## Working on tests and discovery

[Agent trials](agent-trials.md) · [Tool grading](tool-grading.md) · [Reproduce a finding](agent-loop.md) · [Host visibility](host-visibility.md)

## Product research and earlier experiments

These notes record proposals and past tests. Check the live catalog before following an older walkthrough.

[Distribution experiments](organic-distribution.md) · [Installation study](installed-100.md)


| Doc | Use it for |
| --- | --- |
| [Open-model strategy](open-model-strategy.md) | The Free Local vs. Pro thesis and how Pro models graduate to free on-device |
| [Local outcomes](local-outcomes.md) | What people should be able to finish in chat |
| [First ten experiences](first-ten.md) | Proposed review order for the first ten tools |
| [Search measurement](search-measurement.md) | Measuring whether people find tools without knowing their names |
| [Search audit](search-audit.md) | The December 2026 discovery audit |
| [Vision and findings](VISION-AND-FINDINGS.md) | Earlier product thesis and MCP App and WebGPU findings |
