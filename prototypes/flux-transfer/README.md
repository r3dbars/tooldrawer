# Offline FLUX range scheduling experiment

Run `node --test prototypes/flux-transfer/transfer.test.mjs` and
`node prototypes/flux-transfer/bench.mjs` from the repository root on Node 24.
No network, model, browser or disk cache is used.

Try **two 32 MiB windows** first in a future desktop experiment. Four requests
in flight gave no further clean-link gain here and doubled the request count.
With a slower link the two-window gain shrank to 140 ms over 512 MiB.
The serial row uses the current window size with this prototype's retry policy.
These are modeled times, not measurements of the shipping downloader.

| Concurrent windows | Clean ms (requests) | Partial ms (requests) | Partial extra MiB | Slow ms | Aborted reads | Saved / sent MiB at cancel |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 1 × 64 MiB | 4800 (8) | 5250 (10) | 32 | 32160 | 1 | 64 / 70.4 |
| 2 × 32 MiB | 4100 (16) | 4425 (18) | 16 | 32020 | 2 | 64 / 83.2 |
| 4 × 16 MiB | 4100 (32) | 4362.5 (34) | 8 | 32020 | 4 | 80 / 83.2 |

The virtual clock charges 100 ms setup per request and shares one FIFO
128 MiB/s payload link. Slow uses 20 ms and 16 MiB/s. Partial drops the
first response halfway through. Cancel fires at 750 ms and stops reads
immediately. At that instant two windows wasted 12.8 MiB more than serial.
Each 4 KiB synthetic block represents 4 MiB. Hashing and writes run outside
virtual time. The model omits congestion, throttling, device costs and
cancellation lag. The 64 MiB cap covers planned range payloads only, excluding
transport buffers, runtime copies and garbage collection.

## Integration boundaries

- Caller supplies trusted file size and base64 SHA-256 parts plus sorted
  missing indices after checking stored blocks. No range crosses a saved gap.
- Bind read(start, exclusiveLimit, signal) to one consented file and revision.
  A real adapter must enforce destination, CORS, status, headers, stream
  bounds, timeout and abort. Only a recoverable partial multi-block read may
  raise PartialWindow. Discard it and retry each half once on the same source.
- Writes are synchronous, ordered and checked for exact length. A slow first
  read holds back later windows. A fatal read cancels peers. A digest mismatch
  stops before writing that block. Keep engine verification, flush, marker
  and resume checks intact. The Node digest here is for offline testing.
- No engine integration, hosted fallback, telemetry or change to consent.
  Real throughput, browser memory, OPFS durability and image output remain
  untested.
