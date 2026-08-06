# DOM-first Browser QA — Integration Guide

Extension version **1.4.1** adds semantic page snapshots and ref-based actions
(with stable `fieldKey` / form grouping and verified `type_ref` / `set_checked_ref`).
This document describes how external QA planners (including QA-sub-agent) should use them.

## Policy

```text
Use read_page as the default observation tool.

Do not request screenshots for ordinary:
- Navigation
- Form filling
- Clicking
- Selection
- Text extraction
- URL / button / success / error verification

Use element refs from the latest read_page snapshot.
After an action, call read_page again to verify.
Before returning done/fail, call capture_proof once.

Use screenshot only when:
- The task is explicitly visual
- DOM information is insufficient
- The target is canvas/map/chart/video
- A visual layout/styling defect is being investigated
  (always include params.reason)
```

## New commands

| Action | Required params | Notes |
|---|---|---|
| `read_page` | — | Returns `{ success, snapshot }` |
| `click_ref` | `snapshotId`, `ref` | Maps to content `PN_ACTION` click |
| `type_ref` | `snapshotId`, `ref`, `text` | Optional `clearFirst`, `pressEnter` |
| `clear_ref` / `select_ref` / `hover_ref` / `double_click_ref` / `scroll_ref` | `snapshotId`, `ref` | |
| `press_key` | `key` | Optional `ref` + `snapshotId` |
| `wait_for_page` | optional `timeoutMs`, `quietPeriodMs` | MutationObserver quiet period |
| `capture_proof` | optional `purpose`, `status`, `summary`, `targetRef`, `fullPage` | Clears overlays first |

## Example loop

```text
open_url → wait_for_page → read_page
→ type_ref / click_ref (one action)
→ wait_for_page (if navigation likely)
→ read_page (verify)
→ … repeat …
→ capture_proof
```

## Stale refs

If `snapshotId` does not match the live content-script snapshot:

```json
{
  "success": false,
  "code": "STALE_SNAPSHOT",
  "message": "The page snapshot changed. Call read_page again before acting.",
  "retryable": true,
  "nextAction": "read_page"
}
```

## Backward compatibility

Still supported: `click`, `type`, `extract_dom`, `screenshot`, `execute_js`.

Treat selector-based `click`/`type` as fallbacks. Prefer refs when available.

## Migration from screenshot-first plans

1. Replace observation `screenshot` steps with `read_page`.
2. Replace `click`/`type` with `click_ref`/`type_ref` using refs + `snapshotId`.
3. Remove before/after screenshots around each action.
4. Add a single `capture_proof` at the end.
5. Keep `screenshot` only with a recorded visual `reason`.

## QA-sub-agent status

The planner/execute agents in this Cursor workspace have been updated to prefer
`read_page` / ref actions / `capture_proof`. Reload the Chrome extension (**1.4.0**)
and restart `Visual QA Agent.py` so both sides speak the new actions.

## Manual test checklist

1. Form completion via refs — no mid-run screenshots; one final proof
2. Navigation + `wait_for_page` + `read_page` URL/heading verify
3. Stale ref → `STALE_SNAPSHOT`
4. Password fields masked as `••••••`
5. Proof image has no yellow overlay / red pointer / highlights
6. Visual fallback screenshot requires `reason`
7. Legacy `click` / `type` / `extract_dom` / `screenshot` still work

## Known limitations

- Cross-origin iframes are not snapshotted
- Closed shadow DOM is not traversed
- Canvas / WebGL / map tiles need `screenshot` with reason
- Restricted Chrome pages (`chrome://`, Web Store, PDF viewer) cannot inject content scripts
- Playwright fallback agents do not implement ref actions (use the Chrome extension)
