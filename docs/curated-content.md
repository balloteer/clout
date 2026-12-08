# Curated portrait videos

The active feed contains **59 posts**: 50 credited Blender film excerpts and nine human-made creator videos. Four 9:16 YouTube Shorts are bundled for reliable demo playback; five 9:16 Solana/SKR posts stream from X. The seven prior AI-generated picks are retired from the feed. Older curated rows and their existing positions remain addressable, so the database retains 84 catalog rows while returning 59 in the public feed.

Source publishers are not represented as owners or endorsers of Clout-operated markets. Every creator post keeps the publisher, original date, and source link in the UI.

| Topic  | Publisher       | Delivery | Size      | Duration | Published  | Source                                                                    |
| ------ | --------------- | -------- | --------- | -------- | ---------- | ------------------------------------------------------------------------- |
| Viral  | Red Bull        | Bundled  | 720×1280  | 25.0s    | 2026-11-09 | [YouTube Short](https://www.youtube.com/shorts/_72h8SbCgqE)               |
| Viral  | Dude Perfect    | Bundled  | 720×1280  | 30.0s    | 2026-09-30 | [YouTube Short](https://www.youtube.com/shorts/HKdAMTdCcwA)               |
| Viral  | Zach King       | Bundled  | 720×1280  | 21.0s    | 2026-10-31 | [YouTube Short](https://www.youtube.com/shorts/UW2tv5OOpgI)               |
| Viral  | Nick DiGiovanni | Bundled  | 720×1280  | 27.0s    | 2026-12-06 | [YouTube Short](https://www.youtube.com/shorts/8nlWfe0Ja7k)               |
| SKR    | Airforcetuan    | X stream | 1080×1920 | 56.3s    | 2025-11-19 | [Original post](https://x.com/airforcetuanNFT/status/1991160618393506023) |
| Solana | Solflare        | X stream | 720×1280  | 17.8s    | 2026-08-27 | [Original post](https://x.com/solflare/status/2092953519162794455)        |
| SKR    | vana            | X stream | 720×1280  | 35.2s    | 2026-09-01 | [Original post](https://x.com/coinempress/status/2094722038090871169)     |
| SKR    | Oshzone         | X stream | 720×1280  | 18.1s    | 2025-12-30 | [Original post](https://x.com/OshzoneW/status/2005940485718958128)        |
| Solana | SolanaFloor     | X stream | 720×1280  | 47.6s    | 2026-10-06 | [Original post](https://x.com/SolanaFloor/status/2107505136323219524)     |

The four bundled files are H.264/AAC portrait excerpts. The five X renditions were frame-reviewed with ffprobe and contact sheets; portrait containers with blurred padding, embedded landscape video, or dense prompt panels were rejected. The Seeker 40:89 player uses a centered cover crop.

## Demo engagement and prediction evidence

Demo posts receive deterministic presentation engagement derived from the post ID. YouTube posts display 18,000–81,999 seeded likes and 280–1,799 seeded comments; X posts display 1,200–11,999 likes and 45–599 comments; bundled film samples use smaller ranges. Each post also receives five deterministic preview comments. Real Clout likes and comments are stored separately and added to the displayed totals.

These presentation values are not upstream-platform metrics, do not create social-action ledger rows, and never enter prediction resolution. Prediction evidence counts only eligible, verified, first-party Clout actions during the frozen observation window. The API tests this separation directly.

The standard investment registry still has 80 finalized devnet DBC markets across active and archived content. In the active feed, the 50 licensed samples and five X posts have standard investment markets. All 59 active posts have separate devnet prediction markets. The first three preserved questions are:

- Red Bull: **Will this video hit 48 Momentum?**
- Zach King: **Will 9 verified Seekers like this?**
- Dude Perfect: **Will 4 verified Seekers join the conversation?**

The other markets rotate through calibrated Momentum, verified-like, verified-comment and qualified-backer outcomes.

## Delivery and rights

The YouTube excerpts and their posters are stored under `apps/mobile/assets/media/`; the X videos remain remote and require network access. The web template sends no referrer because the X media CDN rejects localhost referrers. The 50 Blender samples remain the fully licensed offline catalog; their exact credits and reproduction steps are in [CREDITS.md](../apps/mobile/assets/media/CREDITS.md).

Public availability does not grant redistribution rights. The creator excerpts are included for this devnet demo with source attribution; a production release should use each publisher's permitted integration or obtain authorization.
