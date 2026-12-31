# PiKins v0.1.2

This update fixes SVG figures, links, and navigation in DocFoo's Markdown viewer, along with a startup loading-screen hang.

## What's changed

- SVG diagrams now render in DocFoo documents and cited sources, including reference-style images and filenames containing spaces.
- The figure slider sizes SVGs against the document width. At 100%, diagrams fill the reader and stay sharp when the window is expanded. Enlarged SVG previews also fit the available width. Bitmap images retain their original-size limit.
- Relative links open other Markdown files in the viewer, with Back navigation. Section links jump to the matching heading, and linked PDFs and supported files open in their associated applications.
- Document links and figures remain tied to the original library, including when opening older citations. Files outside that library are not accessible through these links.
- Fixed a loading screen that could remain visible when Windows paused its exit animation while the app window was obscured.

## Downloads

- **PiKins-0.1.2-win-x64-setup.exe**: Windows installer.
- **PiKins-0.1.2-win-x64-portable.zip**: Extract and run `PiKins.exe`.
- **SHA256SUMS.txt**: SHA-256 checksums for both downloads.

Requires **Windows x64**. The application is unsigned, so Windows may display a SmartScreen warning.

Connect a model provider in Settings to get started. DocFoo and optional integrations have their own setup. Provider usage may incur charges.

Existing users can use **Check for Updates** in Settings or download the installer/portable ZIP manually.
