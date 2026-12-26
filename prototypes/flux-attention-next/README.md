# FLUX attention experiment

A person enters a prompt, inspects the generated image and saves it locally.
This experiment targets time spent in full image attention. It changes no
downloads, weights, cache entries, transfer handling or public worker defaults.

The tiled kernel reloads Q for each group of 16 keys. For noncausal width
128 with more than 16 tokens, keep all 16 queries in shared memory across
key tiles. Each query row has 32 vec4 values and one pad. The group uses
14,848 bytes (528 and 272 vec4 values plus two arrays of 256 floats).
The first key barrier publishes Q. The score barrier protects the last
key read, saving one barrier per tile. Dot order, softmax and V accumulation
are unchanged. Extra shared memory may reduce occupancy and offset the savings.

## Offline checks

From the repository root with Node 24 or later, run

```sh
node --test prototypes/flux-attention-next/candidate.test.mjs tests/flux-attention.test.mjs
```

These tests cover generated source, dispatch selection, CPU cache indexing,
and simulated readback. They do not compile WGSL or measure hardware speed.

## Hardware check for the parent

```sh
mkdir -p ~/tooldrawer-lab/flux/wire/13
node prototypes/flux-attention-next/bench.mjs > ~/tooldrawer-lab/flux/wire/13/attention.html
```

Open the standalone file on the designated desktop WebGPU machine and await
`window.attentionResults`. It uses synthetic data and no model or network.
Small shapes compare both variants with dense FP64 and each other, including
partial tiles, late maxima and fallback cases. Timed shapes compare every
output against tiled. Nonfinite values or maximum absolute error above
0.0001 fail. After readback warmup, eight alternating pairs measure wall time
through queue completion without readback. Speedup is tiled median divided
by cached median. Repeat on target hardware and verify real generated images
before considering integration.

For an isolated worker trial, pass the trusted local contents of
`public/flux/kernels.js` through `withCachedQueries(source)` from
[candidate.mjs](candidate.mjs) before evaluating those kernels in the worker.
Set `self.FLUX_CACHE_Q = true` only for the candidate. Leave
`FLUX_ATTENTION` unset. Missing or false flags, causal attention, other widths,
short sequences and explicit original mode keep their existing paths.
On shader or numerical failure discard the candidate and rerun with the flag
unset in a fresh worker. There is no automatic device recovery or retry.
