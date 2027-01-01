## What this module is for
**Linux Host Monitor** monitors and maintains remote Linux machines over SSH, without an agent: metrics, updates, systemd services, processes and reboot.

## Getting started
1. On the target machine, set up an SSH account (with `sudo` for actions).
2. Add an instance: name, address, user, password or private key.
3. **Test SSH connection**: the test reports the distribution, package manager and privilege level.
4. Click **Pin host key** so that any other machine at the same address is refused afterwards.

## Features
### Overview & resources
Processor, memory, swap, filesystems, network interfaces and history. **SSH terminal** and **Reboot host** buttons (confirmed by typing the host name).

### Updates & packages
**Check for updates**, then install security fixes, a selection or everything. The output is shown live. A badge marks security and kernel packages. When started from the Copilot, a long installation is followed in the background: it is woken up at the end and reports the result.

### systemd services & logs
Filter (all, failed, active), start, stop, restart, reload, and the last 50 journal lines.

### Processes
Sort by CPU or memory and send a signal (graceful or immediate stop). `sshd`, `systemd` and `init` are protected.

### Widget
Host load, pending updates and required reboot.

Actions are reserved for administrators and operators.

Other widget model, **Fleet updates** (pick it in the “Model” list, when adding or from the gear): pending updates of the chosen hosts, most urgent first: security fixes, then required reboot.

## Configuration
| Field | Purpose |
| --- | --- |
| Instance name, IP address / FQDN, SSH port | Target (port 22 by default). |
| SSH host key fingerprint | Recommended against impersonation. |
| Username, Authentication | Private key (default) or password. |
| sudo password | Only if the account lacks `NOPASSWD`. |
| Refresh the package cache | Runs `apt-get update` before auditing. |
| Updates audit interval (hours) | How often to audit (6). |
| Polling interval (s) | How often to collect metrics (30). |

## Troubleshooting
| Message | What to do |
| --- | --- |
| Authentication refused | Check the account, key or password. |
| Host key differs | The machine was reinstalled or impersonated: check before updating the fingerprint. |
| sudo requires a password | Enter it or configure `NOPASSWD`. |
| An installation is already running | Wait for it to finish. |
| Partial upgrade not supported | On Arch, use **Update everything**. |
| systemd unavailable | The Services tab does not apply to this host. |

### Power off (MCP)
The `linux_host_monitor_poweroff_host` tool powers the host off (human approval, host name to confirm). Also used by the UPS module shutdown plans.
