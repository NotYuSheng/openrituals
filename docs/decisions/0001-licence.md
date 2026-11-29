# 0001 · Licence: AGPL-3.0

- Status: accepted
- Date: 2026-11-29
- Issue: #1

## Context

OpenRituals is a self-hosted web application. The two options considered were MIT (most
permissive) and AGPL-3.0 (copyleft that also covers software offered over a network).

|                                         | MIT                      | AGPL-3.0                                       |
| --------------------------------------- | ------------------------ | ---------------------------------------------- |
| Use, change, self-host                  | Yes                      | Yes                                            |
| Changed version run as a hosted service | Changes can stay private | Changes must be published under AGPL           |
| Closed commercial product built on it   | Allowed                  | Not without a separate licence                 |
| Internal use by companies               | Relaxed                  | Fine, though some companies ban AGPL by policy |

Comparable tools (Plane, Parabol) use AGPL-3.0.

## Decision

License OpenRituals under the **GNU Affero General Public License v3.0**.

## Consequences

- Anyone can use and self-host OpenRituals freely.
- Anyone who modifies it and offers it as a service must share their changes.
- Keeping the option of a commercial licence or hosted offering later requires the
  project to hold the rights to contributions; decide on a CLA or DCO before accepting
  outside contributions.
