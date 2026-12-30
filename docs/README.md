# ToolDrawer guides

[Try a tool](https://tooldrawer.app/) · [Get help](../SUPPORT.md) · [Make your first change](../CONTRIBUTING.md)

Each guide says how things work now. Finished run logs, dated plans and old drafts stay in Git history.

## Where should I start?

| I want to… | Read this first |
| --- | --- |
| Check what I saved | [Sample walkthroughs](sample-checks.md) |
| Give my assistant access | [Choose a server](../llms-install.md) and [copy the setup for my client](listings/install-links.md#links-by-client) |
| Cut words out of a video | [Remove Fillers & Pauses: steps, limits and model sources](edit-video.md) |
| Put captions on a video | [Add Captions: styles, transcripts and what it saves](add-captions.md) |
| Make a wide video vertical | [Reframe Video: steps, limits and model sources](reframe-video.md) |
| Work with files in a script | [Commands, schemas and exit codes](agent-cli.md) |
| Understand what stays local | [Follow a voice memo through the code](architecture.md) |
| Try a change on my computer | [Fork and run the app](../CONTRIBUTING.md#make-a-change) |
| Suggest a model | [Describe the job](https://github.com/r3dbars/tooldrawer/issues/new?template=idea.yml) and [read the design philosophy](app-design.md) |

## Find the code

The [tool table](../AGENTS.md#where-things-are) gives each tool's page, calls, command and file. These folders have a short guide of their own: [tools](../src/tools/AGENTS.md), [shared interface](../src/ui/AGENTS.md), [Worker](../src/worker/AGENTS.md), [npm package](../packages/tooldrawer/AGENTS.md), [scripts](../scripts/AGENTS.md) and [tests](../tests/AGENTS.md).

The [live catalog](https://tooldrawer.app/health) shows what ships today. If an old name turns up, `RETIRED` in [tool-names.js](../src/tools/tool-names.js) lists the tools that have left.

## Build a tool

| Doc | Use it for |
| --- | --- |
| [New tool playbook](new-tool-playbook.md) | A new model, from first test to shipped tool |
| [Design philosophy](app-design.md) | [Seven product rules](app-design.md#agent-first-product-rules) for people and agents, plus guidance on the interface |
| [Component guide](component-guide.md) | Reusing controls before adding one |
| [Tool quality checklist](tool-quality.md) | Checks before handoff |
| [MCP tools](mcp-tools.md) | Adding or changing an MCP tool or chat panel |
| [Agent CLI](agent-cli.md) | The `tooldrawer` CLI and local stdio MCP package |
| [Agent skills](agent-skills.md) | When to write a skill and how to check one |

## Models

| Doc | Use it for |
| --- | --- |
| [Model delivery](model-delivery.md) | Pinning, hosting, caching and fallback of model files |
| [Model compression](model-compression.md) | Shrinking a model's download |
| [Local runtime](local-runtime-plan.md) | Running models on GPU or CPU, desktop or phone |
| [Device check](device-check-spec.md) | Deciding before a download whether this device can run a model |
| [Model requirements](model-requirements.md) | Download size, memory and smaller variants of each model. The device check reads this table |
| [Model benchmarks](model-benchmarks.md) | The local model scorecard |
| [Open-model strategy](open-model-strategy.md) | What stays free on the device and what Pro is for |

## Testing

| Doc | Use it for |
| --- | --- |
| [Browser QA](browser-qa.md) | Reproducing bugs and browser test runs |
| [Sample checks](sample-checks.md) | Checking built-in samples and their exports |
| [Sample provenance](sample-provenance.md) | Where sample media, fonts and logos came from |
| [Surface parity](parity.md) | Proving the website, chat panel, CLI and local MCP give the same result |
| [End-to-end proofs](proofs.md) | Running a whole flow and checking its real output |
| [Local image generator](flux-dev.md) | Run the private WebGPU preview and reuse a saved model |
| [Device QA](device-qa.md) | Physical phones |
| [QA fleet](qa-fleet.md) | Running QA on several computers |
| [Host acceptance](host-acceptance.md) | Signed-in checks in Claude, ChatGPT and Grok Bot |
| [Directory acceptance](directory-acceptance.md) | Checks for the focused directory edition |
| [Voice verification](voice-verification.md) | Checking Text to Speech around a release |
| [Local and hosted checks](ci-local.md) | Reproduce trusted changes locally and check results across systems on GitHub |
| [Agent loops](agent-loop.md) | Scores, the release gate, heavy-job slots, triage and fixes |

## Reporting

| Doc | Use it for |
| --- | --- |
| [Telemetry](telemetry.md) | Rules for reports, reporting levels and switches |
| [Telemetry reference](telemetry-reference.md) | Event catalog, error vocabulary, dashboards and runbooks |
| [Host visibility](host-visibility.md) | What each chat app lets us see |

## How people and agents find a tool

| Doc | Use it for |
| --- | --- |
| [Agent trials](agent-trials.md) | Whether agents pick ToolDrawer and finish the job |
| [Installed agent trial](installed-100.md) | Whether an agent that has ToolDrawer reaches for it |
| [Search measurement](search-measurement.md) | Whether people find tools without knowing their names |
| [Tool grading](tool-grading.md) | Scoring the descriptions agents choose from |

## Releases and listings

These are for maintainers.

| Doc | Use it for |
| --- | --- |
| [Distribution](distribution.md) | Releases, npm, the MCP Registry, GitHub and other directories |
| [Directory submission](connector-submission.md) | Claude and ChatGPT directory submissions |
| [Listing drafts](listings/README.md) | Copy and install links for MCP directories |
| [Demos and onboarding](demos/README.md) | How people add ToolDrawer today, and switching to directory links |
| [ToolDrawer package notes](release-notes/next-package.md) | Package changes and guidance for upgrading |

`scripts/listing-media.mjs` makes the tool pictures in `public/listing/`. `scripts/render-brand.mjs` makes the app icons and the share card.
