# Website release recovery

Use this when `npm run release` stops with an uncertain result. Releases from this repository are [on hold](../../docs/distribution.md#publishing-hold) and always need [the owner's explicit request](../../AGENTS.md#development-and-releases). The script refuses to release from here until the hold is lifted. This page approves no deployment, rollback or tag push by itself.

## Offline drill

From the repository root with Node 24.21 or newer, run

```sh
node --permission --allow-fs-read=. --test --test-isolation=none tests/release-public.test.mjs tests/release-recovery.test.mjs
```

The [private release drill](../../tests/release-recovery.test.mjs) injects synthetic npm, Worker, health, smoke, Git and score operations into the release function. Check the failed step, attempted writes, final refs and recorded commits. The [public release tests](../../tests/release-public.test.mjs) cover the refusal and simulate a future public release. A pass verifies local failure paths only.

## Operator checklist

Mark every live check as an [audit](../../docs/telemetry.md). Keep the incident record private and omit secrets and user data.

- [ ] Freeze retries and downstream publication. Record UTC time, failed step, approved full SHA, expected tag, package version and integrity, pre-deploy main SHA and last healthy Worker version ID.
- [ ] Establish state independently. Compare the active Worker ID, traffic percentages, release annotation and `RELEASE_SHA` with uncached `/health`. To confirm the candidate at that endpoint, require `ok: true` and the full approved SHA. Even matching responses before and after smoke checks cannot establish the traffic split.
- [ ] Record the site checks, saved deployment record and Git state separately. Verify the approved fetch and push origin. Compare remote main, the annotated tag object and the commit it points to in one observation. A local tag or a saved deployment record alone cannot confirm the remote tag.
- [ ] Choose the matching row. If the observations change, stop and reconcile them again.

| Observation | Decision |
| --- | --- |
| npm lookup failed or version, integrity or files differ | Stop before deployment. A failed lookup cannot establish that a version is available to publish. Compare the reviewed archive with the registry and installed files. Never republish a version to fix it. |
| Deployment command failed or its reply was lost | The Worker may have changed. Check the actual deployment and traffic. Leave a healthy prior version in place if it still serves all traffic. |
| Health changed during checks, traffic is split, or active state is uncertain | Stop. Check propagation and deployment history before attributing the incident to the candidate. |
| Candidate confirmed at 100% traffic and website or MCP smoke fails | Validate a recovery target below. Keep main and tags unchanged. |
| Saving the deployment record failed or its outcome is unknown | Check the stored record independently. Do not redeploy or write Git refs to reconstruct it. |
| Main push failed or its reply was lost | Stop before tagging. Compare the observed main SHA with the prior SHA and the candidate. If the origin changed, stop without querying the replacement. Escalate missing, unreadable or divergent evidence. Never force a ref. |
| Tag creation or push failed, or a local tag already exists | Check the site and deployment record separately. If remote main and the peeled tag equal the approved SHA and the remote object matches the verified local annotated tag, the tag is complete. No retry is needed. |
| Tag evidence is missing, incomplete, unreadable or conflicting | Stop. A missing tag on an otherwise verified healthy release needs separate approval for tag repair only. Resolve all other discrepancies before proposing a repair. Never move a tag or repeat a deployment to fix a tag. |

## Before proposing restoration

- [ ] Verify the same Worker and environment. Find a previously healthy single-version deployment at 100% traffic with an explicit UUID. Match the version details, full prior commit and prior smoke evidence. Reject the active ID, every attempt at the failed SHA and any unreadable or inconsistent record.
- [ ] Confirm FLUX_BETA is plain text 0 or the release predates that binding. Verify required bindings, data compatibility and availability of the package advertised by the old site. The beta preflight checks deployment history only. It cannot establish prior health or authorize a recovery target.
- [ ] If no target qualifies, stop and escalate with the evidence. Never use an implicit previous version. Record the current and proposed IDs for owner review. Any restoration requires separate authorization. The approved command must name the version: `node_modules/.bin/wrangler rollback <version-id> --message "<reason>"`.
- [ ] After an authorized restoration, verify the selected ID at 100%, prior health SHA, website, server card, install instructions and audit-marked MCP smoke. Reconcile main, tags, npm and registry independently. Record unresolved differences and signed-in host gaps. If verification fails, stop instead of cycling through older versions.
