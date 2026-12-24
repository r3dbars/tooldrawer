# Open-Model Strategy: Free Local Today, Pro Tomorrow, Graduating Down

Date: 2026-12-19
Public statement: [`/pro`](../src/worker/pages.js)

## The Bet

Open-weight AI is getting smaller, faster and better every few months. Models that needed a data-center GPU last year now fit on a laptop. Models that need a laptop today will fit on a phone in 12 to 18 months.

Most people never install Python, Ollama or local model runners, and they never browse Hugging Face. They live in a browser, on a phone and inside chat apps. ToolDrawer puts open-weight models directly in their hands as simple, single-purpose tools.

We are building the tools, interfaces and distribution now — even when the smallest phone-sized model is only "good enough" today — so that every leap in open-weight efficiency upgrades every ToolDrawer user automatically.

## The Two Tiers

### 1. Free Local (On-Device)
- **Always free, no account, no subscription.**
- **100% on-device.** Files stay on the person's phone or computer; zero server GPU cost.
- **Best model that fits in RAM.** Each tool ships the strongest license-clean open-weight model that runs reliably inside real browser and mobile memory limits (for example, Image Upscaler runs a larger model on the website than in a chat panel or the CLI).
- **Automatic upgrades.** Whenever a smaller, sharper open-weight model drops and passes our quality and device RAM checks, the free tool upgrades automatically.

### 2. ToolDrawer Pro (Coming Soon — Hosted GPUs)
- **Tomorrow's quality today, on the exact same phone screen.**
- **For models too large for a device.** High-end music generation, studio-grade stem separation, 3D generation, video and heavy photo/audio editing that cannot fit in mobile or browser RAM yet.
- **Same interface, same MCP tools, same CLI.** Only the runner switches from your device to our rented GPUs.
- **Zero retention.** Before anything is sent, the tool says the job runs on ToolDrawer's server. Inputs and outputs are never logged or kept after the job finishes.

## The Graduation Flywheel

> **Today's Pro models shrink into tomorrow's free local tier.**

Instead of locking capabilities behind a paywall forever, ToolDrawer is transparent about the line between Free and Pro: it is a hardware and model-size boundary, not an artificial feature gate.

1. A breakthrough open-weight model launches at 4 GB to 40 GB. It ships in **Pro** so anyone can use it from a phone right away.
2. Months later, distillation, quantization (INT4/INT8) or a new architecture brings similar quality under ~50-150 MB and ~600 MB runtime RAM.
3. We pin, verify and ship that smaller model into the **Free Local** tier, and Pro moves up to the next frontier of open-weight models.

## Operating Rules

- **License-clean only:** Prefer MIT and Apache 2.0 weights. Never ship non-commercial (CC-BY-NC) or geo-restricted weights.
- **Real-device memory gates:** A mobile path must stay comfortably under iOS Safari's Jetsam ceiling (~600-800 MB renderer RSS). Never crash a phone tab to chase desktop benchmarks.
- **Same tool, swappable engine:** Keep every tool's UI, controls, MCP schema and export format independent of the underlying weights so swapping in a better model is a clean, low-risk upgrade.
- **Prove it on real output:** Judge every model upgrade on realistic inputs (paired against the previous model) before shipping.
