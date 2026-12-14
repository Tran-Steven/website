# Hosted human review

The intended production address is `https://transteven.com/review`. It is not linked from the portfolio. The page sends no private content until its API has authenticated the reviewer. It uses the existing seven-situation `voice-and-state-2` packet, preserves its order and A/B placement, and collects voice and factual judgments separately.

## Current deployment state

This change prepares the application. It does not establish that production is enabled, a private packet has been installed, credentials have been configured, or an actual review has been submitted. Only a production build for cozy-licorice-364ca4 can serve private requests. The service returns 503 until the runtime enable flag and required secrets are present. Deployment previews must remain disabled and receive no production secrets.

The public website contains no private packet, raw answers, private placement map, password, or access token. Development and verification use synthetic examples only. The registered packet fingerprint is `52d962cf0f0561e3d2a5036599490d5ca58efae9081b338889e1cc004d747a72`.

## Reviewer experience

1. Open the direct link and enter the review password.
2. Read each situation and its supplied examples. The three replies in a set are alternatives, not successive messages.
3. Give the voice judgment first, then factual labels for each reply. Nothing is selected automatically. Both a tie and an inability to judge remain valid responses under the existing rubric.
4. Wait for the saved indicator before leaving. Changes are saved after a short pause, with bounded retries for interrupted connections. The saved draft can be reopened on another device using the same password.
5. Confirm the final submission. The accepted export is immutable and receives a SHA-256 receipt. The site stores the raw response privately before attempting GitHub publication.

When two tabs edit the same draft, stale updates are rejected. The page preserves unsaved answers in memory and asks before replacing them with the saved version. If a final-submission response is lost, retries send the same bytes and recover the same receipt. A different second submission cannot overwrite the first.

There is no browser localStorage, sessionStorage, file export, model invocation, inferred label, training action, or automation restart in this flow. In-memory edits that have not been acknowledged are not durable; the UI says so and warns before leaving.

### Testing a more expressive review

The new screen was verified locally at `cf5f8ceee87c3c1212cd6892ff973d4689823a7c`. Keep this draft's preview disabled. An existing hosted preview can show an earlier design. A local preview build on a loopback test server uses the existing practice gate and `/review?practice=study`. The production form, API, authentication, encrypted storage, receipt and original answers are unchanged. All examples are fictional. Do not enter private text.

- Read the short exchange first. Distinguish lines in this fictional scene from separate examples of wording. Each alternative answers the same last turn. Mark any phrase, cite an example or leave a note. Keep voice, fit, access to knowledge, continuity and factual support distinct. A proposal can make sense even if a prior agreement is unsubstantiated.
- Skip or review each alternative before seeing the sets. The starting group alternates between the two exercises. A blank, an explicit skip, a tie, several plausible options and insufficient evidence have different meanings. Indicate a recollection or personal preference separately. Confidence applies to the judgment and never estimates its accuracy. No winner is inferred. A voice preference can coexist with a factual violation.
- The note history is deliberately confined to this tab. Pause and resume here. Leaving a reply or comparison keeps an earlier record for corrections, at most six versions per item, tied to the case, displayed position, exact response and practice rubric. An unchanged retry adds no version. Later changes show exposure to grouping. Finish, reset, reload or close the tab to clear practice. No web storage, submission, label export or automatic interpretation is involved.
- For a real diagnostic require a new authorized development-only pool, context and source-family clearance, blinded candidate identities and ordering, instrument, retention and an independent analysis plan. Preserve prior submissions. A new protocol must separately verify authenticated private resume, conditional writes, revision history, receipt retries and compatible private import. Never send practice data to the registered API. No such version is enabled.

On the operator Mac, 34 website tests passed, including encrypted draft conflict and immutable retry tests. A preview-mode Next build and [browser exercise](../tests/practice-screen.cjs) passed at 1360, 390 and 320 CSS pixels. The harness intercepted the preview origin, served assets only from its loopback build, denied API requests and used a disposable Chrome profile. It checked marking, uncertainty, skip counts, correction history, pause/resume, comparison and clean reload. A separate local HTML export of the same practice component passed the desktop and phone interactions with no external requests. Nothing here measures a person's fidelity. Restore the previous practice source at `003aac5b3f220ed872c48e6a74610308ea64c97e` to roll back without changing stored data.


## Storage and access

The server uses a site-wide Netlify Blobs store with strong reads and conditional writes. One encrypted state object holds the draft, immutable final response, and publication status so a draft/final race cannot reopen a submitted review. AES-256-GCM encrypts the packet and state using a separate runtime key; the storage key is authenticated as associated data. Netlify also encrypts storage and transport.

Every private endpoint checks authentication itself. Authentication is not delegated to Next middleware. The reviewer cookie is Secure, HttpOnly, SameSite=Strict, bound to the password and packet configuration, and expires after 24 hours. Changing the password hash or session secret invalidates existing sessions. Login attempts are limited across function instances; password hashes use scrypt. Mutations require the configured HTTPS origin, JSON content type, and matching host.

The page/API set noindex, no-referrer, no-store and framing restrictions. The review page bypasses the portfolio navigation and footer. Its CSP excludes external scripts, fonts and connections; portfolio font imports live in the home page stylesheet. After acceptance the state endpoint returns only the receipt and delivery state, without reopening the packet. The unlisted address is a convenience, not the access control.

Netlify site stores are shared across deploy contexts. Keep all encryption/authentication/transfer/GitHub secrets restricted to production in Netlify's environment settings, and keep `REVIEW_ENABLED` absent or `0` elsewhere. Do not rely only on `CONTEXT`, which is not a guaranteed function runtime variable. Application guards do not prevent arbitrary privileged deploy code from reading a shared store, so production-only encryption keys and review of deployed code remain necessary.

## Operator setup

This is a one-time engineering task. The reviewer should not need to find, download, upload or move a packet or answer file.

Use Node 22.12 or later. The repository selects Node 22 and pins `@netlify/blobs` 11.1.13, whose conditional-write behavior was inspected. The Pages Router stays on React 18. Next.js and its ESLint config use 15.5.29 under the [maintenance policy](https://nextjs.org/support-policy). Recheck support before the next release. The build runs synthetic service and controller tests first.

Generate the private configuration on the authorized operator host, outside the checkout:

```sh
node tools/review-setup.cjs credentials /absolute/private/review.env
```

The command prompts for a password without displaying it, writes a new mode-0600 file, and refuses to overwrite an existing file. It generates independent random session, encryption and transfer secrets. The file starts disabled and contains no GitHub token. Add that credential separately at the hosting provider. The generated values are alternatives for a first installation. Reuse existing protected values across deployments to keep old data readable. Never commit it, place it in a build artifact, paste it into an issue, or print it into an agent transcript. Load it using Node's environment-file facility; do not source it as shell code because the password hash contains dollar signs.

Configure these values in the existing Netlify site's production runtime environment:

| Variable | Purpose |
| --- | --- |
| `REVIEW_ENABLED` | `1` only after installation and production qualification; otherwise `0` |
| `REVIEW_ORIGIN` | Exact HTTPS origin, `https://transteven.com`, without trailing slash |
| `REVIEW_PASSWORD_HASH` | Generated scrypt hash; never the password itself |
| `REVIEW_SESSION_SECRET` | Generated 64-character hex secret |
| `REVIEW_ENCRYPTION_KEY` | Generated 64-character hex key; preserve it to retain access to stored records |
| `REVIEW_TRANSFER_TOKEN` | Separate generated 64-character hex credential for the private importer |
| `REVIEW_STORE_NAME` | `persona-human-review-v1` |
| `REVIEW_GITHUB_BRANCH` | Only permitted branch, `evidence/persona-human-review` |
| `REVIEW_RECEIPT_MODE` | Defaults to `github`. An explicit production value of `hold` queues private publication while the credential is unavailable. |
| `REVIEW_GITHUB_TOKEN` | Server-side fine-grained token restricted to the private Persona repository with Contents read/write. Required in `github` mode. Omit entirely during a hold. |

### Holding receipt delivery

Use a hold only when the operator cannot verify a repository-limited token. Set the exact branch and store explicitly. Keep the normal origin, authentication, session, encryption, transfer and deployment checks in force. The site saves an immutable encrypted final response and marks delivery pending. Retries make no GitHub requests while the credential is absent. The reviewer can close the page after acceptance. No second submission is needed.

To release pending receipts, verify the dedicated credential's repository and grants, set it as a production secret and switch the mode to `github` in the same deployment. Keep the existing store, packet and keys. The scheduled publisher or a manual delivery retry can then reconcile the original receipt. Verify the private evidence file and import separately. A missing credential without an explicit hold, or a credential supplied alongside a hold, leaves the gate closed.

The GitHub destination repository is fixed in server code to `Tran-Steven/llm`. The application verifies that it is private before publication and accepts only the exact branch above. Key syntax checks cannot verify the actual repository grant. The dedicated `evidence/persona-human-review` branch was prepared through the authorized GitHub connection on December 12, 2026; verify its existence before enabling delivery; the server never creates branches or writes main. Do not grant additional repository or workflow permissions for this feature.

An authorized host with the existing frozen `human/packet.json` can seed the encrypted packet directly. It checks the site ID, project name, primary domain and packet hash before writing. It needs the Netlify site ID and setup token in its environment plus the encryption key. The seed path does not need the password, signing key, transfer credential or GitHub token. The worker and seed client use the same Blobs region (us-east-2). Supply the private environment file through Node, not an inline shell command:

```sh
node --env-file=/absolute/private/review.env tools/review-setup.cjs seed /absolute/private/records/human/packet.json
```

The setup command hashes the original bytes against the registered fingerprint, validates the packet, encrypts it, writes only if absent, and verifies the stored result. It never uploads the private A/B map or existing judge responses. An identical retry is safe. Never rebuild a new packet to make seeding pass. Use the original registered packet or stop and resolve its identity.

Keep the original private packet and maps in their existing archive. Preserve the encryption key and transfer credential in the approved secret store. This page does not download checkpoints or model weights onto the Mac, and redeploying the website does not delete site-wide review data.

## GitHub receipt and private import

The site writes one deterministic file to:

```text
reviews/human-submissions/<submission_sha256>.json
```

The receipt includes protocol, packet/submission hashes, acceptance time and sparse aggregate counts. It excludes conversation text, item-level choices, notes, maps and credentials. Its status is `submitted_pending_private_import`; this does not claim local locking, judge agreement, persona improvement or training readiness.

GitHub delivery is attempted after the final response is durable. A native Netlify scheduled function retries pending delivery hourly, even when the review page is closed. Retries first verify the deterministic destination file and never overwrite a differing receipt. A timed-out successful GitHub write is recovered by reading back the same file. Pending delivery is shown separately from accepted submission. Normal Netlify hosting/function usage may consume the existing plan's allowance; this change does not authorize a paid upgrade.

The companion [Persona importer PR #488](https://github.com/Tran-Steven/llm/pull/488) reads `GET /api/review/transfer` with the separate transfer credential, validates the registered packet, exact raw bytes and aggregates, and calls the existing local `lock_submission`. It preserves the raw export hash and accepts an identical existing lock as an idempotent retry. The hosted JSON wrapper carries `receipt`, `raw_base64`, `delivery` and `githubUrl`; only the decoded raw answer bytes become `human-locked.json`.

The existing authorized engineering task can import after seeing the GitHub receipt. This change does not start or install a Mac poller, activate Do Again, create a new model/judge submission, score against hidden maps automatically, rent a GPU or change any production Persona decision. The existing scoring command remains a separate explicit engineering action after private locking.

## Qualification before enabling real review

Run `npm run test:review` and `npm run build` on the proposed revision. Service tests use synthetic packets and injected atomic storage/GitHub adapters. The controller harness transpiles the actual frontend and exercises save/retry/conflict/submission behavior with mocked React hooks and accelerated timers. Neither is a React DOM test or evidence of live Netlify persistence. A deployed preview of the closed gate has also been opened in a real cloud browser; it rendered the unavailable state without exposing a packet.

For authenticated end-to-end qualification, use a separate staging site and an explicitly separate synthetic registration in a test-only build; the production build deliberately accepts only the original registered packet. Check unauthorized API denial, direct transfer denial with the reviewer cookie, correct password login, no shared/CDN caching, no external requests, cross-device resume, stale-tab rejection, lost-response recovery, and receipt publication into a private test destination. Do not install a synthetic packet or submit synthetic labels in the production calibration. Verify production-only secret scoping and that a deploy preview cannot decrypt or serve the production packet.

Use only the real packet for the final production installation; do not submit synthetic answers against it. On production, inspect the disabled gate first, then authenticated packet loading and the registered hash. Record the deployed commit, origin, hosting configuration, credential scope and actual receipt delivery outcome separately from local test results. Do not describe the hosted page as live until those checks pass.

The hosted transport is `website-review-v1`. Its HTML differs from the registered offline page. The original packet hash, schema, selection, wording semantics and blinded placement are retained; this transport does not claim the offline `blank_page` hash or create independent evaluation evidence.

## Sources

- [Next.js on Netlify](https://docs.netlify.com/build/frameworks/framework-setup-guides/nextjs/overview/)
- [Netlify Blobs: conditional writes, consistency, sensitive data and shared deploy stores](https://docs.netlify.com/build/data-and-storage/netlify-blobs/)
- [Function runtime environment variables](https://docs.netlify.com/build/functions/environment-variables/)
- [Scheduled Functions](https://docs.netlify.com/build/functions/scheduled-functions/)
- [GitHub repository contents API](https://docs.github.com/en/rest/repos/contents#create-or-update-file-contents)
- [Next.js supported releases](https://nextjs.org/support-policy)
