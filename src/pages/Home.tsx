import { useEffect, useRef } from "react";
import { startGame, stopGame } from "@/game/boot";

export default function Home() {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    startGame(canvas);
    return () => stopGame();
  }, []);

  return (
    <div id="game-root">
      <canvas id="game-canvas" ref={canvasRef} aria-label="Игровая карта космической станции" />
      <div className="screen-vignette" />

      <div id="ui-overlay">
        <header id="game-hud" className="game-hud">
          <div className="hud-left">
            <div className="mini-brand"><span className="brand-dot" /> SPACE SUSPECTS</div>
            <div className="hud-status-row">
              <span id="role-badge" className="role-badge">ИМПОСТОР</span>
              <span id="alive-counter" className="alive-counter">В ЖИВЫХ: 9</span>
              <span id="network-badge" className="network-badge" hidden>ОНЛАЙН</span>
            </div>
          </div>
          <div id="room-label" className="room-label">СТОЛОВАЯ</div>
          <div className="hud-actions">
            <button id="mute-button" className="icon-button" type="button" aria-label="Выключить звук">🔊</button>
            <button id="pause-button" className="icon-button" type="button" aria-label="Пауза">Ⅱ</button>
          </div>
        </header>

        <aside id="objective-card" className="objective-card">
          <span className="eyebrow">ВАША ЗАДАЧА</span>
          <strong id="objective-title">Останьтесь последними</strong>
          <span id="objective-copy">Устраняйте экипаж незаметно.<br />На собрании можно изгнать невиновного.</span>
          <div id="task-list" className="task-list" hidden />
          <div className="objective-progress"><i id="crew-progress" /></div>
        </aside>

        <div id="interaction-prompt" className="interaction-prompt" hidden>Жертва рядом</div>
        <div id="event-toast" className="event-toast" role="status" />

        <div id="action-dock" className="action-dock">
          <button id="report-button" className="action-button report" type="button" disabled>
            <span className="action-icon">!</span>
            <span className="action-copy"><b>РЕПОРТ</b><small>R</small></span>
          </button>
          <button id="task-button" className="action-button task" type="button" disabled hidden>
            <span className="action-icon">✓</span>
            <span className="action-copy"><b id="task-button-label">ЗАДАНИЕ</b><small>F</small></span>
            <span id="task-progress-ring" className="cooldown-ring" />
          </button>
          <button id="kill-button" className="action-button kill" type="button" disabled>
            <span className="action-icon">×</span>
            <span className="action-copy"><b id="kill-button-label">УБИТЬ</b><small>E</small></span>
            <span id="kill-cooldown-ring" className="cooldown-ring" />
          </button>
        </div>

        <div id="controls-hint" className="controls-hint">
          <span><kbd>WASD</kbd> движение</span>
          <span id="kill-control"><kbd>E</kbd> убить</span>
          <span id="task-control" hidden><kbd>F</kbd> задание</span>
          <span><kbd>R</kbd> репорт</span>
          <span id="pause-control"><kbd>Esc</kbd> пауза</span>
        </div>

        <section id="title-screen" className="full-screen title-screen">
          <div className="title-stars" />
          <div id="setup-panel" className="title-panel lobby-panel">
            <div id="lobby-kicker" className="title-kicker">ЛОББИ · ЛОКАЛЬНАЯ ИГРА С БОТАМИ</div>
            <h1><span>SPACE</span><strong>SUSPECTS</strong></h1>
            <div className="mode-tabs" role="group" aria-label="Режим игры">
              <button id="local-mode-button" className="mode-tab selected" type="button">С БОТАМИ</button>
              <button id="online-mode-button" className="mode-tab" type="button">ОНЛАЙН</button>
            </div>
            <div id="lobby-layout" className="lobby-layout">
              <div id="local-role-section" className="lobby-section role-section">
                <span className="lobby-label">ВАША РОЛЬ</span>
                <button id="role-impostor" className="role-card impostor selected" type="button">
                  <span className="role-symbol">×</span>
                  <span><b>ИМПОСТОР</b><small>Убивайте и не попадайтесь</small></span>
                  <i>✓</i>
                </button>
                <button id="role-crew" className="role-card crew" type="button">
                  <span className="role-symbol">✓</span>
                  <span><b>ЭКИПАЖ</b><small>Задания и поиск предателя</small></span>
                  <i>✓</i>
                </button>
                <p id="lobby-role-hint" className="lobby-role-hint">Устраняйте экипаж, избегайте свидетелей и переживайте голосования.</p>
              </div>
              <div className="lobby-section settings-section">
                <label className="lobby-label" htmlFor="player-name">ИМЯ ИГРОКА</label>
                <input id="player-name" className="player-name-input" type="text" defaultValue="АРСЕН" maxLength={12} spellCheck={false} />
                <span className="lobby-label">ЦВЕТ ЧЕЛОВЕЧКА</span>
                <div id="color-options" className="color-options">
                  {[
                    ["#ef3340", "Красный"], ["#2687ff", "Синий"], ["#ffd43b", "Жёлтый"],
                    ["#35d07f", "Зелёный"], ["#ff70b7", "Розовый"], ["#ff8b2c", "Оранжевый"],
                    ["#9b6cff", "Фиолетовый"], ["#e9f2f5", "Белый"], ["#45d9e8", "Голубой"],
                  ].map(([color, name], index) => (
                    <button key={color} className={`color-swatch ${index === 0 ? "selected" : ""}`} style={{ "--crew": color } as React.CSSProperties} data-color={color} type="button" aria-label={name} title={name} />
                  ))}
                </div>
                <div id="difficulty-setting">
                  <label className="lobby-label" htmlFor="difficulty-select">СЛОЖНОСТЬ</label>
                  <select id="difficulty-select" className="difficulty-select" defaultValue="normal">
                    <option value="easy">Спокойная смена</option>
                    <option value="normal">Обычная</option>
                    <option value="hard">Сложная</option>
                  </select>
                </div>
              </div>
            </div>
            <div id="online-options" className="online-options" hidden>
              <label className="lobby-label" htmlFor="room-code-input">КОД КОМНАТЫ ДЛЯ ПОДКЛЮЧЕНИЯ</label>
              <input id="room-code-input" className="room-code-input" type="text" maxLength={6} placeholder="НАПРИМЕР, K7M2PQ" autoCapitalize="characters" spellCheck={false} />
              <div className="online-actions">
                <button id="create-room-button" className="primary-button" type="button">СОЗДАТЬ КОМНАТУ</button>
                <button id="join-room-button" className="secondary-button" type="button">ВОЙТИ ПО КОДУ</button>
              </div>
              <p id="online-status" className="online-status" role="status">2–9 игроков · свободные места займут боты</p>
            </div>
            <button id="start-button" className="primary-button lobby-start" type="button">НАЧАТЬ СМЕНУ <kbd>SPACE</kbd></button>
            <div className="lobby-tips"><span><kbd>WASD</kbd> движение</span><span><kbd>R</kbd> репорт</span><span><kbd>F</kbd> задания за экипаж</span></div>
            <div className="title-footer"><span id="lobby-count-label">1 ИГРОК · 8 БОТОВ</span><span id="wins-label">ПОБЕД: 0</span></div>
          </div>
          <div id="online-room-panel" className="title-panel online-room-panel" hidden>
            <span className="eyebrow">ПУБЛИЧНАЯ ОНЛАЙН-КОМНАТА</span>
            <h2>ЭКИПАЖ СОБИРАЕТСЯ</h2>
            <p>Передайте этот код другу:</p>
            <button id="copy-room-code" className="room-code-display" type="button" title="Скопировать код"><span id="online-room-code">------</span><small>НАЖМИТЕ, ЧТОБЫ СКОПИРОВАТЬ</small></button>
            <div id="online-player-list" className="online-player-list" />
            <p id="online-room-status" className="online-status" role="status">Ожидаем игроков…</p>
            <button id="online-start-button" className="primary-button" type="button">НАЧАТЬ МАТЧ</button>
            <button id="leave-room-button" className="secondary-button" type="button">ПОКИНУТЬ КОМНАТУ</button>
          </div>
        </section>

        <section id="pause-screen" className="full-screen modal-screen" hidden>
          <div className="modal-card compact">
            <span className="eyebrow">СМЕНА ПРИОСТАНОВЛЕНА</span>
            <h2>ПАУЗА</h2>
            <p>Боты и таймеры остановлены.</p>
            <button id="resume-button" className="primary-button" type="button">ПРОДОЛЖИТЬ <kbd>ESC</kbd></button>
            <button id="restart-pause-button" className="secondary-button" type="button">НАЧАТЬ ЗАНОВО</button>
            <button id="lobby-pause-button" className="secondary-button" type="button">ВЕРНУТЬСЯ В ЛОББИ</button>
          </div>
        </section>

        <section id="report-banner" className="report-banner" hidden>
          <div className="report-siren">!</div>
          <div><span>ОБНАРУЖЕН ТРУП</span><strong id="report-reporter">ТРЕВОГА</strong></div>
        </section>

        <section id="meeting-screen" className="full-screen modal-screen meeting-screen" hidden>
          <div className="modal-card meeting-card">
            <div className="meeting-heading">
              <div><span className="eyebrow">ЭКСТРЕННОЕ СОБРАНИЕ</span><h2>КТО ПРЕДАТЕЛЬ?</h2></div>
              <div className="meeting-heading-side">
                <div id="meeting-timer" className="meeting-timer" role="timer" aria-label="Осталось времени на голосование">00:45</div>
                <div className="meeting-stamp">ГОЛОСОВАНИЕ</div>
              </div>
            </div>
            <p id="meeting-subtitle" className="meeting-subtitle">Обсудите случившееся и выберите подозреваемого.</p>
            <div className="meeting-time-track"><i id="meeting-time-progress" /></div>
            <div className="meeting-layout">
              <div className="vote-panel">
                <div id="vote-grid" className="vote-grid" />
                <button id="skip-vote-button" className="secondary-button skip-button" type="button">ПРОПУСТИТЬ ГОЛОСОВАНИЕ</button>
                <div id="meeting-result" className="meeting-result" hidden>
                  <h3 id="meeting-result-title">НИКТО НЕ ИЗГНАН</h3>
                  <p id="meeting-result-copy" />
                  <div id="vote-summary" className="vote-summary" />
                  <button id="meeting-continue-button" className="primary-button" type="button">ВЕРНУТЬСЯ НА СТАНЦИЮ</button>
                </div>
              </div>
              <aside id="meeting-chat" className="meeting-chat">
                <div className="chat-heading">
                  <span>ЧАТ ЭКИПАЖА</span>
                  <small id="chat-mode-label">ЛОКАЛЬНО · С БОТАМИ</small>
                </div>
                <div id="chat-messages" className="chat-messages" role="log" aria-live="polite" aria-label="Сообщения собрания" />
                <form id="chat-form" className="chat-form">
                  <input id="chat-input" type="text" maxLength={160} placeholder="Написать сообщение…" aria-label="Сообщение в чат собрания" autoComplete="off" />
                  <button id="chat-send" type="submit" aria-label="Отправить сообщение">➤</button>
                </form>
              </aside>
            </div>
          </div>
        </section>

        <section id="end-screen" className="full-screen modal-screen" hidden>
          <div className="modal-card compact end-card">
            <span id="end-kicker" className="eyebrow">СМЕНА ОКОНЧЕНА</span>
            <div id="end-emblem" className="end-emblem">★</div>
            <h2 id="end-title">ПОБЕДА</h2>
            <p id="end-copy" />
            <div className="end-stats">
              <div><strong id="stat-kills">0</strong><span id="stat-kills-label">УСТРАНЕНО</span></div>
              <div><strong id="stat-meetings">0</strong><span>СОБРАНИЙ</span></div>
            </div>
            <button id="restart-end-button" className="primary-button" type="button">ЕЩЁ ОДНА СМЕНА</button>
            <button id="lobby-end-button" className="secondary-button" type="button">СМЕНИТЬ РОЛЬ / В ЛОББИ</button>
          </div>
        </section>
      </div>
    </div>
  );
}
