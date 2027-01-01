## What this module is for
**Docker Manager** monitors and administers local or remote Docker engines: containers, Compose stacks, logs, images, volumes, networks and Swarm. One instance = one Docker host.

## Getting started
1. Add an instance and choose the **Connection mode** (SSH recommended for a remote host).
2. With SSH, fetch the fingerprint then **Pin** the host key.
3. **Test connection**, then save.

## Features
### Containers & Stacks
- **By stack** or **List** view, search and state filter.
- Start, stop, restart, pause, remove; group actions on a stack.
- **Inspect**: mounts, variables (masked), network, labels, JSON.
- **Edit** recreates the container; volumes are kept and the previous one is restored on failure.

### Console / Logs
Search, level, live tail, copy and download.

### Images, volumes & networks
List and remove (the name must be retyped for a volume). **Clean up dangling images** shows an estimate first. On a large host, the cleanup can take several minutes.

**Automatic cleanup** (per-instance setting, administrator, disabled by default) periodically deletes dangling images, or all unused images. It never touches volumes or networks.
- The first run happens one period after saving. It is postponed while the host is unreachable or during a deployment.
- The minimum age counts from when the image was built, not from when it was last used.
- "All unused" also deletes older versions kept for rollback and locally built images.
- If the instance's host changes, save the setting again.

### + Deploy
A container or a Compose stack (validate syntax and ports first). Progress is displayed. Ready-to-use templates are in the **Application catalog**.

**From a repository** (Compose stack tab): when the GitHub or Gitea module has an instance, pick the instance, repository, branch and Compose file path, then **Load file**. The stack stays linked: **Edit**, then **Redeploy from repository** takes the latest file and keeps the variables (manual edits are then replaced). Only the Compose file is read. Access to the source module is required to create the link. Not available for a satellite-managed host.

### Swarm
Overview, nodes, services, stacks, secrets, configs and overlay networks. **Form a swarm…** links several instances. Open ports 2377/tcp, 7946/tcp+udp and 4789/udp between hosts. Management is done from a manager.

### Widget
Running, stopped and failing containers, CPU and RAM.

Everyone can view the inventory; logs, inspection and actions are reserved for administrators and operators. Showing sensitive values is administrator-only and audited.

Widget models: when adding to the desktop, the **Model** list offers, besides **Standard**: **Top 10 CPU (containers)**, **Top 10 memory (containers)**. The model can be changed later with the widget's gear button (**Widget settings**). The “all instances” view only exists with Standard.

## Configuration
| Field | Purpose |
| --- | --- |
| Connection mode | `ssh` (encrypted tunnel, no Docker port exposed), `local-socket` (mounted socket: root-equivalent access) or `tcp-proxy` (prefer TLS). |
| Host, port, user, authentication | SSH or TCP access. |
| Host key fingerprint | Protects against impersonation. |
| TLS, certificates | For the TCP proxy. |
| Allowed host mount roots | Host folders deployments may mount. |
| Allow Docker socket / “host” network | Off by default; enable only knowingly. |
| Polling interval (s) | 15 by default. |

## Troubleshooting
- **Host unreachable**: check address, port, account and that the SSH user can access Docker.
- **Port already published**: change the host port.
- **Edit refused for a stack container**: edit the stack's Compose instead.
- **Application needing the Docker socket**: enable the option on the instance.
- **Last manager**: it cannot be demoted, removed or made to leave.
