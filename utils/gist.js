const GIST_API = 'https://api.github.com/gists';
const DEFAULT_FILENAME = 'khovanka-playlist.json';

function authHeaders() {
    return {
        'Authorization': `Bearer ${process.env.GITHUB_TOKEN}`,
        'Accept': 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28',
        'Content-Type': 'application/json',
    };
}

async function fetchGist(gistId, filename) {
    const res = await fetch(`${GIST_API}/${gistId}`, { headers: authHeaders() });
    if (!res.ok) throw new Error(`Failed to fetch Gist: ${res.status}`);
    const data = await res.json();
    const raw = data.files?.[filename]?.content;
    if (!raw) throw new Error(`File ${filename} not found in Gist`);
    return JSON.parse(raw);
}

async function appendTrackToGist(gistId, track, filename = DEFAULT_FILENAME) {
    const current = await fetchGist(gistId, filename);
    const tracklist = Array.isArray(current.tracklist) ? current.tracklist : [];
    const artistArray = Array.isArray(track.artists)
        ? track.artists
        : track.artists.split(', ').map(a => a.trim()).filter(Boolean);
    const artists = artistArray.length === 1 ? artistArray[0] : artistArray;
    tracklist.push({ title: track.title, artists });

    const updated = { ...current, tracklist };
    const res = await fetch(`${GIST_API}/${gistId}`, {
        method: 'PATCH',
        headers: authHeaders(),
        body: JSON.stringify({
            files: { [filename]: { content: JSON.stringify(updated, null, 2) } },
        }),
    });
    if (!res.ok) {
        const err = await res.json().catch(() => ({}));
        throw new Error(`Failed to update Gist: ${res.status} ${err.message || ''}`);
    }
}

module.exports = { appendTrackToGist };
