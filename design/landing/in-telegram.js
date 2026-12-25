const insideTelegram = new URLSearchParams(location.search).has("tg");
document.documentElement.classList.toggle("in-telegram", insideTelegram);
