# Browser workflow

When operating AR or AL13, prefer the installed browser extension and its Terminal Hub browser tools for browser tasks.

Use browser_tabs, browser_switch_tab, browser_snapshot, browser_read, browser_scroll, browser_click and browser_fill as appropriate. A browser snapshot is structured page data, not a screenshot. Refresh the snapshot before actions that require its reference.

Use screenshots, OS mouse/keyboard tools, or Desktop Commander only when the extension cannot perform the requested task (for example browser-internal settings or installing an extension). Do not use these alternatives to bypass a denied action or local confirmation. Report the reason for a fallback. Do not retry commands automatically after a timeout; check the current device/job state first.

Keep existing local permissions and confirmation requirements. Use the user's existing authenticated browser session for ordinary browser tasks; do not extract or share browser cookies, credentials, or tokens.

The private source repository is GANTERMIST/terminal-hub-browser. Both devices use the same release version. Keep local browser profiles, native-host registration, tokens, state files, device identity and credentials outside Git. Only publish reviewed source code.
