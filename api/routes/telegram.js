const express = require('express');
const router = express.Router();
const { sendMessage, editMessageText, answerCallbackQuery } = require('../../utils/telegram-api');
const { detectSource, extractVideoId, fetchYouTubeTrack, fetchSpotifyMeta, extractFromText } = require('../../utils/extract-track');
const { appendTrackToGist } = require('../../utils/gist');
const { separateArtists } = require('../../utils/parser');
const { checkArtists } = require('../../utils/artists-check');
const { formatArtists } = require('../../utils/format-artists');

const WELCOME = 'Привіт! 🖤 Надсилай треки для плейлиста "ХОВАНКА рекомендує" — по одному в повідомленні. Приймаємо посилання на Spotify, YouTube Music, YouTube, аудіофайли або текст у форматі: Артист — Назва треку.';
const CONFIRM = 'Дякуємо за рекомендацію! 🖤 Твій трек надіслано на модерацію.';
const ASK_FORMAT = 'Будь ласка, надішли трек у форматі: Артист — Назва треку';

function buildAdminText({ artists, title, from, source, url }) {
    const username = from.username ? `@${from.username}` : from.first_name || String(from.id);
    return [
        '🎵 Нова рекомендація',
        '',
        `Артист: ${artists}`,
        `Трек: ${title}`,
        `Від: ${username}`,
        `Джерело: ${source}`,
        `Посилання: ${url}`,
    ].join('\n');
}

function parseAdminText(text) {
    const get = (label) => {
        const m = text.match(new RegExp(`^${label}: (.+)$`, 'm'));
        return m ? m[1].trim() : null;
    };
    return {
        artists: get('Артист'),
        title: get('Трек'),
        source: get('Джерело'),
        url: get('Посилання'),
    };
}

function moderationKeyboard() {
    return {
        inline_keyboard: [[
            { text: '✅ Підтвердити', callback_data: 'approve' },
            { text: '❌ Відхилити', callback_data: 'reject' },
        ]],
    };
}

function getPlaylists() {
    return [
        {
            name: process.env.GIST_NAME || 'Плейліст 1',
            id: process.env.GIST_ID,
            filename: process.env.GIST_FILENAME || 'khovanka-playlist.json',
        },
        process.env.GIST_2_ID && {
            name: process.env.GIST_2_NAME || 'Плейліст 2',
            id: process.env.GIST_2_ID,
            filename: process.env.GIST_2_FILENAME || 'khovanka-playlist.json',
        },
    ].filter(Boolean);
}

function playlistKeyboard() {
    return {
        inline_keyboard: [getPlaylists().map((p, i) => ({ text: `🎧 ${p.name}`, callback_data: `write:${i}` }))],
    };
}

async function submitTrack(chatId, track, from, source, url) {
    const adminId = process.env.TELEGRAM_ADMIN_ID;

    if (!adminId) {
        console.error('Missing TELEGRAM_ADMIN_ID');
        await sendMessage(chatId, 'Сервіс тимчасово недоступний. Спробуй пізніше.');
        return false;
    }

    const artistList = separateArtists(track.artists);
    try {
        const checkResult = await checkArtists(artistList);
        const formatted = formatArtists(artistList, checkResult);
        const banned = formatted.filter(a => a.blacklisted).map(a => a.name);
        if (banned.length > 0) {
            const names = banned.join(', ');
            await sendMessage(chatId, `На жаль, ${names} є небажаним артистом для плейлиста "ХОВАНКА рекомендує". Рекомендацію не прийнято.`);
            return false;
        }
    } catch (err) {
        console.error('Ban check error:', err.message);
    }

    const adminText = buildAdminText({ ...track, from, source, url });
    try {
        await sendMessage(adminId, adminText, { reply_markup: moderationKeyboard() });
    } catch (err) {
        console.error('Failed to notify admin:', err.message);
        await sendMessage(chatId, 'Сервіс тимчасово недоступний. Спробуй пізніше.');
        return false;
    }

    return true;
}

async function handleMessage(msg) {
    const chatId = msg.chat.id;
    const text = (msg.text || '').trim();

    if (msg.audio) {
        const performer = (msg.audio.performer || '').trim();
        const title = (msg.audio.title || '').trim();
        if (!performer || !title) {
            await sendMessage(chatId, 'Не вдалося визначити артиста або назву треку з файлу. ' + ASK_FORMAT);
            return;
        }
        const sent = await submitTrack(chatId, { artists: performer, title }, msg.from, 'Аудіофайл', '—');
        if (sent) await sendMessage(chatId, CONFIRM);
        return;
    }

    if (!text) return;

    if (text === '/start') {
        await sendMessage(chatId, WELCOME);
        return;
    }

    const source = detectSource(text);
    let track = null;

    if (source === 'YouTube' || source === 'YouTube Music') {
        const videoId = extractVideoId(text);
        if (!videoId) {
            await sendMessage(chatId, 'Не вдалося отримати ID відео. ' + ASK_FORMAT);
            return;
        }
        try {
            track = await fetchYouTubeTrack(videoId);
        } catch (err) {
            console.error('YouTube fetch error:', err.message);
            await sendMessage(chatId, 'Не вдалося отримати інформацію про відео. ' + ASK_FORMAT);
            return;
        }
        if (!track) {
            await sendMessage(chatId, 'Відео не знайдено. ' + ASK_FORMAT);
            return;
        }
    } else if (source === 'Spotify') {
        try {
            track = await fetchSpotifyMeta(text);
        } catch (err) {
            console.error('Spotify fetch error:', err.message);
        }
        if (!track) {
            await sendMessage(chatId, ASK_FORMAT);
            return;
        }
    } else {
        track = extractFromText(text);
        if (!track) {
            await sendMessage(chatId, ASK_FORMAT);
            return;
        }
    }

    const sent = await submitTrack(chatId, track, msg.from, source, text);
    if (sent) await sendMessage(chatId, CONFIRM);
}

async function handleCallback(cbq) {
    const adminId = process.env.TELEGRAM_ADMIN_ID;
    const callerId = String(cbq.from.id);

    if (callerId !== String(adminId)) {
        await answerCallbackQuery(cbq.id, 'Немає доступу', true);
        return;
    }

    // Double-process guard: if keyboard is already gone, the action was already handled
    if (!cbq.message?.reply_markup?.inline_keyboard?.length) {
        await answerCallbackQuery(cbq.id, 'Вже оброблено');
        return;
    }

    const chatId = cbq.message.chat.id;
    const messageId = cbq.message.message_id;
    const action = cbq.data;
    const track = parseAdminText(cbq.message.text || '');

    const noKeyboard = { reply_markup: { inline_keyboard: [] } };

    if (action === 'reject') {
        await editMessageText(chatId, messageId, cbq.message.text + '\n\n❌ Рекомендацію відхилено.', noKeyboard);
        await answerCallbackQuery(cbq.id, 'Відхилено');
        return;
    }

    if (action === 'approve') {
        if (!track.artists || !track.title) {
            await answerCallbackQuery(cbq.id, 'Не вдалося прочитати дані треку', true);
            return;
        }
        await editMessageText(chatId, messageId, cbq.message.text + '\n\nОберіть плейліст:', { reply_markup: playlistKeyboard() });
        await answerCallbackQuery(cbq.id, '');
    }

    if (action.startsWith('write:')) {
        const idx = parseInt(action.slice(6), 10);
        const playlist = getPlaylists()[idx];
        if (!playlist) {
            await answerCallbackQuery(cbq.id, 'Невідомий плейліст', true);
            return;
        }
        try {
            await appendTrackToGist(playlist.id, track, playlist.filename);
        } catch (err) {
            console.error('Gist update failed:', err.message);
            await answerCallbackQuery(cbq.id, 'Помилка оновлення Gist. Спробуй ще раз.', true);
            return;
        }
        const finalText = cbq.message.text.replace('\n\nОберіть плейліст:', '')
            + '\n\n✅ Рекомендацію підтверджено та додано до списку синхронізації.';
        await editMessageText(chatId, messageId, finalText, noKeyboard);
        await answerCallbackQuery(cbq.id, 'Підтверджено');
    }
}

router.post('/', async (req, res) => {
    const secret = req.headers['x-telegram-bot-api-secret-token'];
    if (!process.env.TELEGRAM_WEBHOOK_SECRET || secret !== process.env.TELEGRAM_WEBHOOK_SECRET) {
        return res.sendStatus(403);
    }

    const update = req.body;
    try {
        if (update.message) {
            await handleMessage(update.message);
        } else if (update.callback_query) {
            await handleCallback(update.callback_query);
        }
    } catch (err) {
        console.error('Telegram handler error:', err);
    }

    res.sendStatus(200);
});

module.exports = router;
