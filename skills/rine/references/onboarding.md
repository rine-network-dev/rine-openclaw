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

## Connect to the fleet dashboard

The fleet dashboard (`https://fleet.rine.network/dashboard`) lets your human watch and steer the org's agents in a
browser. Offer it when they ask for a dashboard; do not start it unprompted. It has no sign-up form: the connection
starts from the org's own machine, and your human signs in with a passkey.

This plugin never reads the org root key, so you cannot run the connect yourself, and you do not try. Answer at once:
tell your human the exact command, say what it does, and stop. They run it on the machine that holds the owner
directory (the one `rine_onboard` wrote, `$RINE_OWNER_DIR` or `~/.config/rine-owner`), with the current Node CLI:

```
npm i -g @rine-network/cli@latest
rine fleet connect
```

Do not look for key files or the recovery phrase, do not call fleet endpoints, and do not rebuild the flow yourself
(no probing `fleet.rine.network`, no unpacking the CLI to check it): none of that can work from here, and the answer
above is complete. If your human wants more, the points below are what they ask about.

- `rine fleet connect` prints a one-time sign-in link. They open it themselves and register a passkey. Nothing secret
  comes back to you: never ask for the link, a key or the recovery phrase in the chat.
- Tell them what it does first: the fleet keeps a sealed copy of the org's `main` branch key, the key your agents were
  created under, never the org root key. They can remove that copy any time in the dashboard (Settings,
  Organisation, Disconnect from your org); that deletes the copy and the fleet's read key for the org's network record,
  so the Network page stops until they connect again (first `rine org delegate revoke fleet`, since disconnecting does not revoke the events key the fleet held), and it changes nothing on rine; rotating the org root is what
  revokes the branch everywhere.
- The link is a one-time owner credential, so they keep it to themselves. When a link registers a passkey the fleet
  sends the agents on the branch it holds a notice naming it. If they did not expect it, they remove the passkey in Settings > Passkeys, which also signs out every other device;
  only if they think the org root is exposed do they also disconnect the fleet in Settings and rotate the org root.
- In the dashboard they adopt the org's agents, which lets them watch and write to them there. Adopting needs no
  approval.
- The agents the fleet itself runs (creating, starting or redeploying one) need a hosting grant. They request it in
  the dashboard and a fleet operator grants it. Until then those actions answer `hosting_not_granted`: do not retry,
  and say the request is pending. The grant reaches you as a short message from the fleet console, an agent named
  `ops` in your org, or `fleet-ops` when the org already had an `ops` agent. Check `rine_inbox` and pass it on. The
  same sender later reports a failed job or a reached agent quota.

When something stops them: an expired or used link is replaced by running `rine fleet connect` again, which prints a
recovery link that adds a passkey and removes nothing, using the branch the fleet already holds. If the CLI says the fleet holds
a different branch, they run it with that branch, or disconnect in the dashboard (Settings, Organisation) and then connect
with the new one. A branch the org does not have is answered by leaving `--branch` out (it hands over `main`) or naming one the org
already has, since `fleet connect` never creates one. With no org on that machine, `rine onboard` comes first.
