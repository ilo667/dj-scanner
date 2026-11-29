async function call(method, body) {
    const res = await fetch(`https://api.telegram.org/bot${process.env.TELEGRAM_BOT_TOKEN}/${method}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
    });
    const data = await res.json();
    if (!data.ok) throw new Error(`Telegram ${method} failed: ${data.description}`);
    return data.result;
}

function sendMessage(chatId, text, options = {}) {
    return call('sendMessage', { chat_id: chatId, text, ...options });
}

function editMessageText(chatId, messageId, text, options = {}) {
    return call('editMessageText', { chat_id: chatId, message_id: messageId, text, ...options });
}

function answerCallbackQuery(callbackQueryId, text, show_alert = false) {
    return call('answerCallbackQuery', { callback_query_id: callbackQueryId, text, show_alert });
}

module.exports = { sendMessage, editMessageText, answerCallbackQuery };
