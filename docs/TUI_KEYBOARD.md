# TUI Keyboard Reference

The dashboard is a full-screen Ink application with alternate-screen rendering, cursor restoration, resize handling and a non-TTY text fallback.

## Navigation

| Key | Action |
| --- | --- |
| `1`–`9` | Original nine views (Overview, Projects, Git, Pull Requests, Timeline, Search, Sessions, Settings, Diagnostics) |
| `b` | Briefing |
| `a` | Attention |
| `c` | Contributions |
| `v` | Privacy audit |
| `d` | Database diagnostics |
| `↑` / `↓` | Move selection |
| `PgUp` / `PgDn` | Page through a list |
| `Home` / `End` | First / last item |
| `←` / `→` or `f` | Cycle filter/tab |
| `s` | Sort pull requests |
| `Enter` | Open details for the selected item |
| `Esc` | Close overlay / return to Overview |
| `q` | Quit |
| `?` | Help overlay |
| `r` | Refresh all data |
| `p` | Pause/resume tracking (with confirmation) |
| `/` | Focus the inline query |
| typing / `Backspace` | Edit the query when focused |
| `Tab` | Leave query input |

Service-backed views (Briefing, Attention, Contributions, Privacy, Database) load bounded data in a deferred effect, so typing and navigation remain responsive. They share the same services as the CLI.

## Responsive behavior

Layout thresholds: 180 and 150 columns use wide layout; 120 and 96 use medium/narrow; 90 and 70 use minimal/narrow with hidden or compact sidebar. Tables truncate cells, panels clamp to content height, and the mini navigation strip is used when the sidebar is hidden.
