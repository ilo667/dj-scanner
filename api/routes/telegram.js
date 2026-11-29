const express = require('express');
const router = express.Router();
const { sendMessage, editMessageText, answerCallbackQuery } = require('../../utils/telegram-api');
const { detectSource, extractVideoId, fetchYouTubeTrack, fetchSpotifyOEmbed, extractFromText } = require('../../utils/extract-track');
const { appendTrackToGist } = require('../../utils/gist');
const { separateArtists } = require('../../utils/parser');
const { checkArtists } = require('../../utils/artists-check');
const { formatArtists } = require('../../utils/format-artists');

const WELCOME = 'Привіт! 🖤 Надсилай треки, які хочеш рекомендувати для плейлиста "ХОВАНКА рекомендує". Надсилай по одному треку в повідомленні — посилання на Spotify, YouTube Music, YouTube або у форматі: Артист — Назва треку.';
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

async function handleMessage(msg) {
    const chatId = msg.chat.id;
    const text = (msg.text || '').trim();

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
        let spotifyData = null;
        try {
            spotifyData = await fetchSpotifyOEmbed(text);
        } catch (err) {
            console.error('Spotify oEmbed error:', err.message);
        }
        const hint = spotifyData?.title ? ` Ми знайшли трек «${spotifyData.title}». Будь ласка, надішли у форматі: Артист — ${spotifyData.title}` : ` ${ASK_FORMAT}`;
        await sendMessage(chatId, 'Для Spotify потрібно вказати артиста вручну.' + hint);
        return;
    } else {
        track = extractFromText(text);
        if (!track) {
            await sendMessage(chatId, ASK_FORMAT);
            return;
        }
    }

    const adminId = process.env.TELEGRAM_ADMIN_ID;
    const gistId = process.env.GIST_ID;

    if (!adminId || !gistId) {
        console.error('Missing TELEGRAM_ADMIN_ID or GIST_ID');
        await sendMessage(chatId, 'Сервіс тимчасово недоступний. Спробуй пізніше.');
        return;
    }

    const artistList = separateArtists(track.artists);
    try {
        const checkResult = await checkArtists(artistList);
        const formatted = formatArtists(artistList, checkResult);
        const banned = formatted.filter(a => a.blacklisted).map(a => a.name);
        if (banned.length > 0) {
            const names = banned.join(', ');
            await sendMessage(chatId, `На жаль, ${names} є небажаним артистом для плейлиста "ХОВАНКА рекомендує". Рекомендацію не прийнято.`);
            return;
        }
    } catch (err) {
        console.error('Ban check error:', err.message);
    }

    const adminText = buildAdminText({ ...track, from: msg.from, source, url: text });

    try {
        await sendMessage(adminId, adminText, { reply_markup: moderationKeyboard() });
    } catch (err) {
        console.error('Failed to notify admin:', err.message);
        await sendMessage(chatId, 'Сервіс тимчасово недоступний. Спробуй пізніше.');
        return;
    }

    await sendMessage(chatId, CONFIRM);
}

async function handleCallback(cbq) {
    const adminId = process.env.TELEGRAM_ADMIN_ID;
    const gistId = process.env.GIST_ID;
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
        try {
            await appendTrackToGist(gistId, track);
        } catch (err) {
            console.error('Gist update failed:', err.message);
            await answerCallbackQuery(cbq.id, 'Помилка оновлення Gist. Спробуй ще раз.', true);
            return;
        }
        await editMessageText(chatId, messageId, cbq.message.text + '\n\n✅ Рекомендацію підтверджено та додано до списку синхронізації.', noKeyboard);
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
