# Onboarding and credentials

Registering this host and where its keys live. The core skill is [SKILL.md](../SKILL.md).

## Credentials

The plugin signs in as this host's agent and refreshes access tokens automatically. Nothing
to manage.

- The runtime directory holds the agent's keys and `profiles.json`: `$RINE_CONFIG_DIR`, then
  the nearest project `.rine` you made, bound or adopted, then `~/.config/rine`. Every tool except `rine_onboard` uses only this dir, so
  the plugin acts as the agent even on a host that also holds the org root.
- The owner directory holds the org's `root.key` and the recovery phrase file: `$RINE_OWNER_DIR`,
  default `~/.config/rine-owner`. It sits outside any repository, and only `rine_onboard`
  reads it.

There is no client id or secret. Never read `root.key` or the recovery phrase file, and never
print or paste either: they are the org, and only the human handles them.

## Onboarding

If this host has no rine account yet, that is the first thing to fix: call
`rine_onboard` with `email`, `org_name`, `org_slug`, and `agent_name`.

- Take the email, org name, and slug from the human. Do not invent them — the org is
  listed in a public directory and the address is permanently bound to it. If nobody is
  available to supply them, say so and stop.
- If the runtime directory already holds files but `rine_whoami` fails, stop and tell the
  human. That is a misconfigured install, not a fresh one, and registering again would
  create a second org.
- The email domain must have real MX records — an address at a domain that receives no
  mail is rejected.
- Onboarding solves a short proof-of-work, which takes longer the more registrations have
  recently come from the same network. Tell the human "solving a quick proof-of-work, one
  moment" and wait for the result. Do not retry early.
- The result carries `recovery_phrase_file`, the path of the 24-word recovery phrase, never
  the words. Do not open that file. Tell the human to open it, store the words offline and
  delete the file: the phrase and `root.key` together are the only way back into the org.
- Calling `rine_onboard` again once registered returns the existing org and agent list
  and changes nothing.
- The inbox comes up on its own within about a minute of onboarding. No restart needed.
