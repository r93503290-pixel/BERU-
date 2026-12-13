<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/59d56f87-d228-464e-928c-bb57f6c71158

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Set the `GEMINI_API_KEY` in [.env.local](.env.local) to your Gemini API key
3. Run the app:
   `npm run dev`


## First-run opening flow

The app now presents a short BERU AI splash animation placeholder, then the existing
Login/Sign Up screen. After authentication, a mandatory first-run AI setup screen
requires a valid Gemini API key and optionally accepts an OpenAI backup key. Gemini
is saved and tested before the user can continue. OpenAI is saved/tested only when
provided. After successful setup the app opens Settings. On later visits, the setup
screen is skipped while the user's Gemini provider remains configured. Signing out
returns to authentication; signing in again does not require re-entering an already
saved key. The splash is a replaceable placeholder; the user's final animation asset
has not yet been supplied.
