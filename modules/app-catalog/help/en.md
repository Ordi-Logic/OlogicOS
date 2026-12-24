## What this module does
The **Application catalog** installs applications on machines you have already declared: Docker hosts, Linux (SSH), Windows, or a new LXC container on Proxmox. When the application matches a module, its instance can be added to OlogicOS at the end.

## Getting started
1. Declare at least one machine: a Docker, Linux host, Windows or Proxmox instance.
2. Open the catalog, choose an application and click **Deploy**.
3. Choose the machine, check the parameters, confirm.

## Features
### Catalog
- Each card shows the available platforms: Docker, Linux, LXC (Proxmox), Windows.
- Filter by platform, category or source (module, built-in, custom).
- **Deploy** requires an administrator or operator account.

### Add the instance to OlogicOS
- Box checked: the module instance is created, and OlogicOS monitors and manages the application.
- Box unchecked, or module not installed: the application is installed, but OlogicOS does not manage it. Generated passwords are stored in your **vault**.

### Deployments
The **Deployments** tab keeps the history: status, log, access address. After a failure, **Clean up** removes what was created (containers, volumes, LXC). A native Linux or Windows installation is not cleaned up automatically.

### My recipes
Administrators only, because a recipe runs as administrator on the machine.
1. **New recipe**: start from a blank recipe or a copy. **Duplicate** is also available on each card.
2. **General**: name, icon, linked module. **Parameters**: what is asked at deployment, and generated passwords.
3. **Platforms**: Docker image, Compose file, Linux packages or Windows installer. The **{ }** button inserts a parameter or a password.
4. **Instance**: what the linked module's instance will contain.
5. **Review**: errors to fix and a preview of what will be run.

**Publish** makes the recipe available to operators; a draft stays hidden from them. **Export** and **Import** exchange a recipe as a file; an import always arrives as a draft.

### Widget
Latest deployments and their status.

## Configuration
No fields to fill in.

## Troubleshooting
| Message | What to do |
| --- | --- |
| No compatible machine is declared | Add a Docker, Linux, Proxmox or Windows instance. |
| The Docker instance does not allow the requested access | Allow the Docker socket in that instance's settings. |
| The port is already in use | Choose another port. |
| The service did not respond in time | Check the log; the application may still be starting. |
| The Windows account must be an administrator | Use an administrator account in the Windows instance. |
| The installer checksum does not match | The vendor's file has changed: update the recipe. |
| This recipe was changed in the meantime | Close it and open it again. |
