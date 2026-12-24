## What this module is for
The **File manager** browses and transfers files between storages: local folders, SFTP, FTP/FTPS, SMB, NFS, WebDAV, S3, GridFS, Google Drive, system connectors and SSH hosts. It is reserved for administrators and operators.

## Getting started
1. **Add storage**, choose its type and fill in the fields.
2. **Test the connection**, then save.
3. Click the storage on the left to browse its files.

## Features
### Panes
- The left list groups module projects, your storages, system connectors and SSH hosts.
- **Open a second pane** to work between two storages.
- Filter, multiple selection and breadcrumb.

### Actions
New folder, upload, download, rename, copy, move, delete. Text files open in the File editor.

On a phone, tapping a file name opens it (or downloads it).

### Transfers
Copies and moves run in the background. When a file already exists: **Keep both**, **Skip** or **Overwrite**.

### Access (administrator)
The **Access** button opens system connectors and SSH hosts to operators, to the AI or to web publishing. The AI never has more rights than the person using it.

### Widget
Number of storages and running transfers.

## Configuration
The fields shown depend on the **Storage type**.

| Type | Main fields | Note |
| --- | --- | --- |
| Local folder | Root folder | Server folder or mounted volume; application folders are refused. |
| SFTP | Host, user, password or key | Pin the host key fingerprint. |
| FTP / FTPS | Host, encryption, credentials | A self-signed certificate must be accepted explicitly. |
| SMB | Host, share, domain | Requires `smbclient` on the server. |
| NFS (v3) | Export path, UID, GID | No NFSv4-only and no Kerberos. |
| WebDAV | Endpoint (URL) | Full URL of the root folder. |
| S3 | Bucket, keys, region | Empty endpoint for AWS; path-style addressing for MinIO. |
| GridFS | MongoDB URI, database, bucket | |
| Google Drive | Service account JSON key, folder ID | Share the folder with that account. |

**Operator access** and **AI access** default to *None*. **Web publishing** and **File servers** let server modules use this storage. Secrets are encrypted; leave the field empty to keep the value.

## Troubleshooting
- **Authentication failed**: check the account and password or key.
- **Target refused**: forbidden host, or the host key no longer matches the fingerprint.
- **TLS certificate rejected**: install a valid certificate or accept the self-signed one.
- **Empty list**: an administrator must grant you access.
