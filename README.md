# strptime generator

Paste a date string, get the format string that parses it. Runs entirely in the browser: no build step, no dependencies, no server.

Example: `Thu, 25 Oct 2018 20:25:39 -0000` →

| Target | Format |
|---|---|
| Python / C / Ruby | `%a, %d %b %Y %H:%M:%S %z` |
| Go | `Mon, 02 Jan 2006 15:04:05 -0700` (or `time.RFC1123Z`) |
| Java | `EEE, dd MMM yyyy HH:mm:ss xx` |
| .NET | `ddd, dd MMM yyyy HH:mm:ss zzz` |

Each target also gets a code snippet, warnings for things the parser can't handle, and built-in shortcuts where they exist (`time.RFC3339`, `datetime.fromisoformat`, `DateTimeFormatter.ISO_OFFSET_DATE_TIME`, ...).

## Supported targets

- **strftime family:** Python, pandas, C/POSIX strptime, C++20 `std::chrono::parse`, Ruby, Rust chrono, R, PHP `createFromFormat`
- **Unicode patterns:** Java/Kotlin/Scala `java.time`, Java `SimpleDateFormat`, Swift/Objective-C `DateFormatter`
- **JavaScript:** date-fns, Luxon, Moment.js, Day.js, built-in `Date`
- **Other:** Go, C#/.NET, Rust `time` crate
- **SQL:** MySQL/MariaDB, PostgreSQL, Oracle, BigQuery, Spark SQL/Databricks

## Run locally

ES modules need HTTP, not `file://`:

```sh
python3 -m http.server 8000
# open http://localhost:8000
```

## Test

```sh
node --test
```

## Deploy to GitHub Pages

1. Push this directory to a GitHub repo.
2. In the repo: **Settings → Pages → Build and deployment → Source: Deploy from a branch**, then pick `main` and `/ (root)`.
3. The site appears at `https://<user>.github.io/<repo>/`.

## Layout

- `src/detect.js`: splits the input into typed pieces (year, month name, offset, ...)
- `src/targets.js`: renders those pieces for each language
- `app.js`, `index.html`, `style.css`: the UI

## License

Apache License 2.0. See [LICENSE](LICENSE).
