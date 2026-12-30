## What this module is for
The **Module catalog** installs, updates and removes OlogicOS modules in batches, with automatic rollback. Changes are reserved for administrators.

## Getting started
Open the catalog and click **Refresh** to read the available versions.

## Features
### Browsing
- Filter by edition (System, Homelab, Pro, Enterprise) and state (installed, not installed, updates), or search by name.
- Each card shows the version, the number of instances, the modules it works with and the required OlogicOS version.

### Preparing a batch
1. Choose **Install**, **Update**, **Remove** or **Update all**.
2. Click **Review batch**: the summary also lists npm dependencies.
3. **Apply and restart**.

OlogicOS downloads and builds without interruption (a few minutes), then restarts. On failure the previous state is restored. The **History** keeps track of batches. If the system refused an operation (`EPERM`, `EACCES`…), the batch log shows the operation and the path involved.

### Widget
Number of installed modules and available updates.

## Configuration
Nothing to fill in. Removing a module keeps its data, but its instances must be deleted first. Modules required by the system cannot be removed.

## Troubleshooting
| Message | What to do |
| --- | --- |
| Requires OlogicOS (version) | Update OlogicOS first. |
| This module still has instances | Delete them in “Modules & instances”. |
| The catalog has changed | Review the batch again. |
| GitHub quota reached | Try again later. |
| The build failed | Nothing was changed; check the server logs. |
| Local git changes | Commit and push them before retrying. |
