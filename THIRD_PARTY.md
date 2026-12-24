# Third-Party Inventory and License Status

## 1. Component Boundaries (What Is and Is Not Redistributed)

| Category | Scope | Redistributed in This Source Package? | License / Notice Status |
| --- | --- | --- | --- |
| **First-party source code** | Application source files listed in `SOURCE_ALLOWLIST.json` (`server/`, `shared/`, `public/`, `python/`, `scripts/`, `tests/`, `docs/`, `fixtures/`). | Yes (source text only) | **No project license adopted.** `package.json` is `"private": true`; no `LICENSE` file exists. |
| **npm dependencies** | Direct dependencies (`dotenv`, `express`, `multer`, `pdfjs-dist`, `pdfkit`, `ws`) and transitive packages resolved by `package-lock.json` (108 lockfile entries). | **No** (`node_modules/` is excluded; installed separately by the user via `npm ci`) | Third-party permissive licenses recorded in `third-party-inventory.json`; open notice items documented below. |
| **Optional Python speech dependencies** | `python/requirements.txt` (`faster-whisper >=1.1,<2`), `python/requirements-lock.txt` (24 Windows reference pins), `python/requirements-streaming.txt` (`moonshine-voice >=0.1.6,<1`). | **No** (installed separately in a user-managed Python venv) | Third-party licenses summarized below; nothing from Python is bundled or redistributed. |
| **External runtimes, models, weights, and SDKs** | Ollama binary and LLM weights, Whisper/CTranslate2 model weights, Moonshine model weights (`MOONSHINE_VOICE_CACHE`), Chromium/Edge binaries, and optional .NET SDKs. | **No** | Separate installations governed by their own upstream terms; model/weight licenses have not been reviewed here. |
| **Binary assets & fonts** | Screenshots, audio, PDFs, browser profiles, custom font files. | **No** | UI diagrams are generated from source; PDF output uses standard built-in PDF fonts from `pdfkit`. |

## 2. npm Dependency Inventory (Verified After Clean `npm ci --ignore-scripts`)

Direct dependencies: `dotenv`, `express`, `multer`, `pdfjs-dist`, `pdfkit`, `ws`.

`package-lock.json` lists **108** entries (`98` installed on `win32-x64`; `0` dev-only; `12` optional platform-specific native `@napi-rs/canvas-*` packages, of which only the host platform package installs; `ws` `8.23.0` is MIT with zero transitive dependencies).

Declared licenses across all 108 lockfile entries (exact versions, integrity hashes, and declared licenses in `third-party-inventory.json`):
- **MIT:** 98 (including `ws`, two legacy `licenses[]` declarations, and the native platform packages)
- **ISC:** 4
- **Apache-2.0:** 2
- **BSD-2-Clause:** 1
- **BSD-3-Clause:** 1
- **0BSD:** 1
- **No `license` field in `package.json`:** 1 (`png-js`, which ships an MIT `LICENSE` file)

Observations and mandatory notice requirements:
- `png-js` declares no `license` field in its `package.json` metadata but ships an MIT `LICENSE` file in its package archive.
- 14 packages (the optional native `@napi-rs/canvas-*` platform packages and `brotli`) ship no separate license file in the installed tree; their declared license is MIT. Confirm upstream notices before redistributing binaries.
- Source-only distribution does not bundle `node_modules/`. If any future release distributes bundled dependencies or binaries, the license text and required notices for every bundled dependency (including Apache-2.0 `NOTICE` files where applicable) must be shipped alongside the bundle.
- Lifecycle scripts were disabled during inspection (`--ignore-scripts`); native-module behavior with scripts enabled has not been assessed.
- `npm audit` was intentionally not run during offline review (it transmits dependency metadata to a registry service). Vulnerability review remains open.

## 3. Optional Python Dependencies (Not Redistributed)

- `python/requirements.txt` (`faster-whisper >=1.1,<2`): A clean virtual environment resolved 24 packages (`python/requirements-lock.txt` records Windows reference constraints, not portable SHA hashes). Licenses reported by installed metadata: MIT (`faster-whisper`, `ctranslate2`, `onnxruntime`, `h11`, `filelock`, `truststore`), BSD-3-Clause (`av`, `click`, `idna`, `protobuf`, `httpx`/`httpcore`, `numpy` composite incl. 0BSD/Zlib/CC0), Apache-2.0 (`huggingface_hub`, `tokenizers`, `hf-xet`, `flatbuffers`), PSF-2.0 (`typing_extensions`), MPL-2.0 AND MIT (`tqdm`), and BSD/MIT-style metadata for `colorama`, `PyYAML`, `anyio`, `fsspec`, `packaging`.
- `python/requirements-streaming.txt` (`moonshine-voice >=0.1.6,<1`): MIT (version `0.1.6` verified locally); model weights are cached locally under `MOONSHINE_VOICE_CACHE` and are not bundled.

## 4. Project License Status (Decision Pending)

**No license has been adopted and no `LICENSE` file exists; `package.json` remains `"private": true`.** Until the owner explicitly chooses and adopts a license, this code must not be described as open source or free to reuse.

Non-binding recommendation for owner review (not adopted): **MIT** (or **Apache-2.0** if explicit patent grant protection is desired). Both are compatible with the permissive dependency set listed above (MPL-2.0 `tqdm` is optional and not redistributed). Key implications for the owner to weigh before deciding:
- An open-source license is irrevocable for copies already distributed under its terms.
- Adopting a license requires an explicit copyright-holder statement and a committed `LICENSE` file; neither exists yet.
- Any project license covers first-party source code only—never Ollama, model weights, Whisper/CTranslate2/Moonshine models, .NET SDKs, or user-supplied datasets.
- Any future binary/bundle redistribution including `node_modules` or Python packages would require shipping every included third-party license text and notice.

### Unresolved Licensing Items Before Publication
1. Owner decision on whether to adopt a project license and add a `LICENSE` file (and whether to keep or remove `"private": true`).
2. Confirmation of `png-js` (missing `license` metadata field, MIT `LICENSE` file present) and the 14 MIT-declared packages lacking a separate installed license file if bundled distribution is ever considered.
3. Completion of an explicit `npm audit` vulnerability check prior to public release.
4. Verification that external model/weight licenses remain clearly separated as user-installed components.
