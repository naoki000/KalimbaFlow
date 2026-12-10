# Test fixtures

Run `npm run fixtures` to download real-format Rocksmith 2014 test files from the MIT-licensed
[Rocksmith2014.NET](https://github.com/iminashi/Rocksmith2014.NET) project (a test CDLC built with
DLC Builder from a public-domain piece). They are used only for local/CI verification and are not
committed to this repository. Tests that need them are skipped when absent.

Never put your own CDLC files here for commits — `*.psarc` and `*.wem` are git-ignored.
