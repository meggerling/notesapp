# ProperNotes website (propernotes.app)

Static marketing site: plain HTML and CSS, no build step. Brand guide:
https://claude.ai/artifact/SHk23tDR5vTzLxeLefyUSH (same family as ProperCal; only the accent differs).

```
index.html      landing page
privacy/        privacy policy (propernotes.app/privacy/), linked from the footer
terms/          terms of service (propernotes.app/terms/), linked from the footer
tokens.css      colour, type and shape tokens (ProperCal's, with the teal accent)
site.css        layout and components
brand/          logo, mark, favicon and app icons (SVG; lettering outlined from Fraunces 600)
_headers        Cloudflare Pages response headers
robots.txt, sitemap.xml
```

Preview locally: `python3 -m http.server 5192 --directory apps/site` (or the `site` entry in `.claude/launch.json`).

## Deploy (Cloudflare)

The site is a Cloudflare Worker named `propernotes` that serves this folder as static assets
(Cloudflare's current form of Pages), on the custom domains `propernotes.app` and
`www.propernotes.app`. Config is in `wrangler.jsonc`; `.assetsignore` keeps this README and the
config from being served.

To publish changes, from this folder:

```bash
npx wrangler deploy
```

(Run `npx wrangler login` once first on a new machine.)

The web app moves to `app.propernotes.app` (a custom domain on the Render service), which every
"Start free" and "Log in" link already points to.
