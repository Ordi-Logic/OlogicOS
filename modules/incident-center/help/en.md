## What this module is for
The **Incident Center** is the monitoring console: it gathers the alerts of every module, deduplicates and correlates them (parent/child), and handles maintenance and escalation.

## Getting started
1. Add the instance (only one) from “Modules & instances”.
2. Tune alerts in the **Alert rules** tab of each monitored instance.
3. To be warned, create an **escalation policy** towards an integration (notification or email).

## Features
### Active incidents
- Header: mean time to resolve, open and correlated incidents.
- Filters by severity, module and status.
- Actions: **Acknowledge** (stops escalation), **Mark resolved**, **Snooze** 1, 4 or 24 h, intervention notes.
- On mobile, tap an active incident on the home screen to open its details; “All incidents” goes back to the list.
- Detail: timeline, metrics and thresholds, technical error, topology impact.
- Co-Pilot AI analysis: probable cause and suggested checks. No action runs automatically.
- Anomalies **under observation** are not confirmed yet: no incident and no notification.

### Maintenance windows
One-off or recurring, on everything, a module or an instance. Matching alerts are silenced.

### Restarts and updates
For 5 minutes after a start, and while the master or a satellite is being updated (then 5 more minutes), new incidents are created **muted** and warning notifications are not sent. An incident that recovers in the meantime closes quietly; if it persists, it is reopened and escalated. The delay after a start is set with `OLOGICOS_STARTUP_GRACE_SEC` (0 = disabled).

### Escalation policies
Minimum severity, target modules, delayed steps (after N minutes), channel, recipients, language and recovery notification.

### History & statistics
Volume, resolutions, noisiest modules, repetitive alerts.

### Widget
Counters by severity and direct access to the incident.

## Configuration
| Field | Purpose |
| --- | --- |
| Parent/child correlation window (s) | Delay to attach an alert to its upstream cause (60). |
| Expiry of alerts without recovery (min) | Closes alerts that are no longer seen (60). |
| AI triage of incidents | Enables pre-diagnosis by the Co-Pilot. |
| Resolved incident retention (days) | How long they are kept (90). |

## Troubleshooting
- **No notification**: you need at least one enabled policy whose minimum severity covers the alert, and a working integration.
- **Late incident**: the alert rule requires several consecutive detections.
- **Co-Pilot unavailable**: configure the Co-Pilot module or disable AI triage.
