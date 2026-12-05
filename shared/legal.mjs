/* shared/legal.mjs
 * Single source of truth for Terms of Service & Privacy Policy:
 * - scripts/build.mjs renders standalone zero-JS /terms and /privacy pages
 * - src/auth.js & server/index.mjs import LEGAL_VERSION for consent recording
 */

export const LEGAL_VERSION = "2026-12-05";
export const LEGAL_EFFECTIVE_DATE = "December 5, 2026";
export const LEGAL_APP_NAME = "temp";
export const LEGAL_SITE_URL = "https://temp.amplify.app";

export const LEGAL_DOCS = {
  terms: {
    slug: "terms",
    title: "Terms of Service",
    shortTitle: "Terms",
    summary:
      "Plain-language rules for playing, building, sharing, and remixing games on temp.",
    sections: [
      {
        heading: "1. Acceptance & Age Requirement",
        paragraphs: [
          `By accessing or using ${LEGAL_APP_NAME} (${LEGAL_SITE_URL}), you agree to these Terms of Service and our Privacy Policy. If you do not agree, do not use the service.`,
          "You must be at least 13 years old — or the minimum age required to consent to digital services in your country (up to 16 in parts of the EEA and UK) — to create an account, sign in, or post content. While games on temp are intended to be family-friendly, accounts are not directed to children under 13.",
        ],
      },
      {
        heading: "2. Accounts & Sign-In",
        paragraphs: [
          "You may create an account with an email and password or sign in through a supported third-party provider (Google, GitHub, or X). You are responsible for keeping your login credentials secure and for activity that occurs under your account.",
          "Usernames must meet our formatting rules and pass automated safety and reserved-name checks. We may reject, reclaim, or rename handles that impersonate others or violate these Terms.",
        ],
      },
      {
        heading: "3. Your Content & Remixing",
        paragraphs: [
          "You retain ownership of the games, code, art, audio, thumbnails, and comments you create on temp.",
          "By publishing a game as Public — or posting comments or leaderboard scores — you grant temp a worldwide, non-exclusive, royalty-free license to host, store, execute, display, and distribute that content to operate the platform.",
          "Remixing: Publishing a game as Public also grants other temp users a non-exclusive, royalty-free license to play and remix (copy and build upon) your public game on temp, with attribution linking back to your original game. Games kept in Draft or Private status are not listed publicly and cannot be remixed by others.",
        ],
      },
      {
        heading: "4. Acceptable Use",
        paragraphs: ["When using temp, you agree not to:"],
        bullets: [
          "Upload or share content that is illegal, infringes intellectual property or privacy rights, or violates others' rights.",
          "Post sexually explicit material, hate speech, harassment, slurs, or content promoting violence or self-harm.",
          "Attempt to bypass game sandboxing, inject malicious code, scrape or overload the service, or artificially manipulate play counts or leaderboards.",
          "Use automated accounts to spam, impersonate another person or brand, or disrupt other users.",
        ],
      },
      {
        heading: "5. Developer & AI Integrations",
        paragraphs: [
          "Studio allows you to create personal API keys to connect external AI coding tools or scripts to your own projects. Keep your keys confidential, revoke them immediately if exposed, and note that you are responsible for any content created or published through connected tools under your account.",
          "External tools and AI subscriptions you connect are governed by their respective providers' terms.",
        ],
      },
      {
        heading: "6. Moderation, Copyright & Enforcement",
        paragraphs: [
          "We may remove games, comments, scores, or usernames, or suspend or terminate accounts that violate these Terms or create a safety, security, or legal risk.",
          "Only publish content you have the right to share. We respond to valid copyright takedown notices and may terminate the accounts of repeat infringers.",
        ],
      },
      {
        heading: "7. Disclaimers, Liability & Updates",
        paragraphs: [
          'temp is provided "as is" and "as available", without warranties of any kind, express or implied. We do not guarantee uninterrupted availability, permanent storage, or error-free execution of user-created games.',
          "To the maximum extent permitted by law, temp and its operators are not liable for indirect, incidental, special, consequential, or punitive damages, or for any loss of data or content resulting from use of the service.",
          "We may update these Terms or change features over time; updated Terms take effect when posted with a new effective date, and continued use constitutes acceptance. These Terms are governed by applicable United States law, except where mandatory local consumer protections apply.",
        ],
      },
    ],
  },

  privacy: {
    slug: "privacy",
    title: "Privacy Policy",
    shortTitle: "Privacy Policy",
    summary:
      "What information temp collects, how it is used, which services help run the platform, and your privacy choices.",
    sections: [
      {
        heading: "1. Information We Collect",
        paragraphs: [
          `This Privacy Policy explains how ${LEGAL_APP_NAME} (${LEGAL_SITE_URL}) collects, uses, and protects information when you browse, play, or build games.`,
        ],
        bullets: [
          "Account & Profile: Your email address and password credentials (or basic profile details such as your name, email address, and provider ID when you sign in with Google, GitHub, or X), your chosen username, avatar color, and a timestamped record of your Terms and age-eligibility confirmation.",
          "Games & Community Activity: Projects, scenes, assets, thumbnails, comments, likes, follows, remixes, public leaderboard scores (when enabled by a game's creator), and aggregate creator statistics.",
          "Play Activity: For signed-in accounts, the games you play, active playtime duration, and personal best scores. Your Play History is private by default and can be switched between Private and Public on your profile.",
          "Usage & Security Data: Standard request metadata (such as IP address and browser user agent) used transiently for rate limiting, operational security logs, and anonymized daily play-count deduplication.",
        ],
      },
      {
        heading: "2. How We Use Information",
        paragraphs: [
          "We use collected information solely to operate, secure, and improve temp — including authenticating accounts, screening usernames for safety, hosting and running games, calculating play counts and leaderboards, preventing abuse, and complying with legal obligations.",
          "We do not sell your personal information or share it for cross-context behavioral advertising.",
        ],
      },
      {
        heading: "3. Browser Storage & Cookies",
        paragraphs: [
          "We do not use third-party advertising cookies, ad pixels, or cross-site tracking scripts.",
          "We use strictly necessary browser storage (localStorage and sessionStorage) only to keep you signed in, complete sign-in redirects, support active Studio sessions, and store local game save progress on your device.",
        ],
      },
      {
        heading: "4. Third-Party Services",
        paragraphs: [
          "To operate temp, limited data is processed by the following service providers:",
        ],
        bullets: [
          "Cloud Hosting & Database (AWS): Application hosting, authentication, database storage, and operational logs run on Amazon Web Services.",
          "Automated Username Moderation (Cloudflare): Candidate usernames entered during sign-up or profile edits are checked by an automated AI moderation service to block abusive handles.",
          "3D Graphics Delivery (jsDelivr CDN): Playing or editing 3D games loads the open-source 3D rendering library from jsDelivr, which receives standard web request metadata such as IP address and browser user agent.",
          "Social Sign-In Providers (Google, GitHub, X): Process authentication only when you choose to sign in with one of those providers.",
          "External Developer & AI Tools: If you generate a Studio API key to connect an external coding assistant or script, that key is stored only as a cryptographic hash on our servers, and data sent to your external tool is governed by its provider's privacy policy.",
        ],
      },
      {
        heading: "5. Public vs. Private Information",
        paragraphs: [
          "Your username, avatar, follower and following lists, Public games, comments, and scores on leaderboard-enabled public games are visible to anyone. Draft and Private games, your email address, and your API keys are never displayed publicly. Your Play History stays private unless you explicitly set it to Public.",
        ],
      },
      {
        heading: "6. Children's Privacy",
        paragraphs: [
          "temp accounts are intended for users aged 13 and older (or the applicable digital consent age in your jurisdiction). We do not knowingly collect personal information from children under 13 and will promptly remove any account identified as belonging to a child under 13.",
        ],
      },
      {
        heading: "7. Retention, Security & Your Rights",
        paragraphs: [
          "We retain account and project information while your account remains active. You can delete your projects, comments, and API keys directly in the app.",
          "We protect data in transit with HTTPS encryption, run user-created games inside isolated browser sandboxes with external network access disabled, and enforce database row-level security.",
          "Depending on where you live (including the EEA, UK, California, and other US states), you may have rights to access, correct, export, or delete your personal information. Updates to this Privacy Policy will be posted on this page with a revised effective date.",
        ],
      },
    ],
  },
};
