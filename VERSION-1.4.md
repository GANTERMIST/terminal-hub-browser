# Version 1.4 development

Browser tools for batching, waiting, element search, select and checkbox controls, navigation, table extraction, compact snapshots, diagnostics, optional downloads and tab grouping.

## File attachment

Open the extension settings. The all-HTTPS-sites attachment switch defaults to off. Choose files or folders using the system picker, including locations on other drives. The extension stores read-only File System Access handles locally. Permission can be revoked in settings; Chrome may require renewed permission after a browser restart.

Use browser_upload_files to discover authorized sources, browser_upload_list_folder for bounded folder listings, and browser_upload with a fresh visible file input reference, source ID and optional path relative to the selected folder. Files remain in the browser until attached. No arbitrary native filesystem path or direct file-content export is provided. A page may upload immediately after attachment. The current per-file limit is 5 MiB. Cross-origin forms and plain HTTP destinations are not supported.

This development branch changes native-companion validation and the extension manifest. Install only after a coordinated review of the extension, companion and Terminal Hub tool allowlist. The v1.3 updater deliberately refuses protocol or manifest policy changes. PDF reading, release-signature verification and full browser integration tests remain outstanding.