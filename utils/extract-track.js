const { separateArtists, parseArtists } = require('./parser');

function detectSource(text) {
    if (/music\.youtube\.com/i.test(text)) return 'YouTube Music';
    if (/youtube\.com|youtu\.be/i.test(text)) return 'YouTube';
    if (/open\.spotify\.com\/track/i.test(text)) return 'Spotify';
    return 'Text';
}

function extractVideoId(url) {
    try {
        const u = new URL(url);
        if (/youtu\.be/.test(u.hostname)) return u.pathname.slice(1).split('/')[0];
        return u.searchParams.get('v') || null;
    } catch {
        return null;
    }
}

async function fetchYouTubeTrack(videoId) {
    const apiKey = process.env.YOUTUBE_API_KEY_BOT;
    const url = new URL('https://www.googleapis.com/youtube/v3/videos');
    url.searchParams.set('part', 'snippet');
    url.searchParams.set('id', videoId);
    url.searchParams.set('key', apiKey);

    const res = await fetch(url.toString());
    const data = await res.json();
    if (!res.ok) throw new Error(data.error?.message || 'YouTube API error');

    const item = data.items?.[0];
    if (!item) return null;

    const snippet = item.snippet;
    const channelTitle = snippet.channelTitle || '';
    const title = snippet.title;

    const artistSet = new Set();

    if (/\s*-\s*Topic$/i.test(channelTitle)) {
        const artist = channelTitle.replace(/\s*-\s*Topic$/i, '').trim();
        if (artist) separateArtists(artist).forEach(a => artistSet.add(a));
    }

    parseArtists(title).forEach(a => artistSet.add(a));

    const artists = artistSet.size > 0 ? [...artistSet].join(', ') : channelTitle;

    // Strip artist prefix from title if format is "Artist - Track Title"
    const dashMatch = title.match(/^.+?\s[-–—]\s(.+)$/);
    const cleanTitle = dashMatch ? dashMatch[1].trim() : title;

    return { artists, title: cleanTitle };
}

async function fetchSpotifyOEmbed(url) {
    const oembedUrl = `https://open.spotify.com/oembed?url=${encodeURIComponent(url)}`;
    const res = await fetch(oembedUrl);
    if (!res.ok) return null;
    const data = await res.json();
    return data.title ? { title: data.title } : null;
}

function extractFromText(text) {
    // Split on em dash, en dash, or " - " (spaced hyphen)
    const match = text.match(/^(.+?)\s*[—–]\s*(.+)$/) || text.match(/^(.+?)\s+-\s+(.+)$/);
    if (!match) return null;
    return { artists: match[1].trim(), title: match[2].trim() };
}

module.exports = { detectSource, extractVideoId, fetchYouTubeTrack, fetchSpotifyOEmbed, extractFromText };
