# `wb`: Workbench in a terminal

`wb` runs **on the machine the daemon runs on** and talks to it over localhost. Over [mosh](https://mosh.org) only changed screen cells cross the network, so it stays usable on links where the web UI does not: lost packets, slow mobile data, a changing IP address.

![wb on a laptop](images/tui.png)

## Install

```bash
make tui-install    # builds tui/ and installs ~/.local/bin/wb
```

`wb` finds the daemon at `http://127.0.0.1:4173` and reads the auth token from `~/.workbench/config.toml`.

| Setting | Effect |
| --- | --- |
| `--url`, `WORKBENCH_URL` | another daemon address |
| `WORKBENCH_PORT` | another port on localhost |
| `--config`, `WORKBENCH_CONFIG_PATH` | another config file |
| `WORKBENCH_AUTH_TOKEN` | the token itself (there is no flag: other users can read a process's arguments) |

## Connect

```bash
mosh <tailscale-name> -- .local/bin/wb
```

- Use the machine's Tailscale name, not its LAN address: it also works away from home.
- mosh logs in over SSH, then uses UDP 60000-61000. Allow those ports if the machine has a firewall.
- A session whose client is gone (phone restarted, app killed) keeps its `mosh-server`. To end those after a week without contact:

  ```bash
  mosh --server='env MOSH_SERVER_NETWORK_TMOUT=604800 mosh-server' <tailscale-name> -- .local/bin/wb
  ```

Closing `wb` or losing the connection never stops a run: runs live in the daemon and `hc`. Only unsent text is lost.

## Screen

From 90 columns on, all lists are stacked on the left, as in lazygit: the focused one grows, the others show their first items. The right side shows the selected item. Runs, PRs and Ask show a summary there until `Enter` opens them, so moving through a list fetches nothing. Narrower screens show one pane at a time.

![wb on a phone](images/tui-phone.png)

Colours come from your terminal's own 16. Green is the focus and blue the selection; yellow, red and magenta are states. `NO_COLOR` works too.

## Keys

`Space` lists what can be done with the current item, `?` shows every key. The essentials:

| Key | Action |
| --- | --- |
| `1`-`6`, `Tab` | Inbox, Runs, PRs, Notes, Tasks, Ask |
| `j` `k`, arrows | move, scroll |
| `f` `b`, `g` `G` | page down and up, first and last |
| `Enter`, `Esc` | open, back |
| `/` | filter the list |
| `R` | refresh |
| `q` | quit |

In a composer, `Enter` sends, `Ctrl+J` starts a new line and `Esc` closes it but keeps the draft.

**Terminals:** in Runs, `o` opens the run's terminal full screen and `t` lists all terminals. `Ctrl+\` detaches and returns to `wb`. Do not leave with `Ctrl+C` or `exit`: those go to the agent and can end it. Scrollback is limited there, because mosh only sends the visible screen; the run's transcript scrolls fully.

**Confirmations:** approvals, merges, reviews, PR comments, ending a run and killing a terminal first show exactly what will happen, and only `y` goes ahead. A request that fails is never repeated by itself. If its outcome is unknown, `wb` says so and reloads the real state.

## Not in `wb`

Use the web UI for images, inline PR comments, coordinator controls, Slack, mail, the vault, Make, schedules and settings.

## Development

The crate is `tui/`, separate from `server/` so it builds in seconds. It only uses the daemon's HTTP API.

| File | Role |
| --- | --- |
| `app.rs` | state and keys; does no I/O: messages in, commands out |
| `ui.rs` | drawing |
| `main.rs` | event loop, background requests |
| `external.rs` | `hc attach` and the editor |
| `api.rs`, `model.rs` | HTTP, SSE and the JSON fields in use |
| `transcript.rs`, `text.rs` | run events to rows; cleaning and wrapping of untrusted text |

Two rules keep it cheap over mosh. Nothing on screen may change unless the data did: no spinners, no seconds counters. And all text from the daemon goes through `text::clean`, so it cannot carry escape sequences.
