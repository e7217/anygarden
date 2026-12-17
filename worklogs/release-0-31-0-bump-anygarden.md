# Release Anygarden 0.31.0

## Situation

Since 0.30.0 the agent map, conversations, settings and workspace have changed.
The node can also join a nearby server with a pairing code. The post-merge
test run for #1087 occasionally dropped a file before the machine returned
its edit token.

## Task

Prepare a minor release with the new UI, LAN pairing, integrated startup and
GPT-6.3 Astra support. Keep the upload checks deterministic.

## Action

Wait for the writable folder controls in the three drag-and-drop tests.
Restore the mock transfer transport after each test, including failed tests.
Update the package version and workspace lock together.

## Result

The release tag is `anygarden-v0.31.0`. The release workflow runs the browser
suite before building the source archive and wheel, creating the GitHub
release and uploading both distributions to PyPI.
