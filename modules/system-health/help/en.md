## What this module is for
**System health** monitors the processor, memory and disk of the machine hosting OlogicOS (or of the satellite node running the instance).

## Getting started
Add an instance from “Modules & instances”. Create one per mount point you want to watch.

## Features
- **Processor**: usage and load over 1, 5 and 15 minutes.
- **Memory** and **Disk**: usage of the chosen mount point.
- **System**: host and uptime.
- **Instances on this node**: the instances running on the same machine.
- **Thresholds**: an excess is shown on screen and raises an alert.

### Widget
The main measurements, right on the desktop.

## Configuration
| Field | Purpose |
| --- | --- |
| Mount point to watch | Path of the measured disk, `/` by default. |
| CPU / memory / disk alert (%) | Thresholds raising an alert (85, 90 and 90 by default). |

## Troubleshooting
- **Waiting for the first measurement**: wait for one collection cycle.
- **Unreadable path**: the mount point does not exist or the server cannot reach it (check the container volumes).
