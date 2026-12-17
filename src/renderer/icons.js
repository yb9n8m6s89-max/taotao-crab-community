// Community UI icons and peach crab
(function () {
  const s = (d, extra = '') =>
    `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;

  const icons = {
    plus: s('<path d="M12 5v14M5 12h14"/>'),
    edit: s('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/>'),
    newChat: s('<path d="M12 3H5a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h14a2 2 0 0 0 2-2v-7"/><path d="M18.4 2.6a2 2 0 0 1 3 3L12 15l-4 1 1-4Z"/>'),
    search: s('<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>'),
    folder: s('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2Z"/>'),
    folderOpen: s('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h7a2 2 0 0 1 2 2v1"/><path d="M3 19 5.5 11h16L19 19Z"/>'),
    settings: s('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 0 0 .3 1.8l.1.1a2 2 0 1 1-2.8 2.8l-.1-.1a1.7 1.7 0 0 0-1.8-.3 1.7 1.7 0 0 0-1 1.5V21a2 2 0 1 1-4 0v-.1a1.7 1.7 0 0 0-1.1-1.5 1.7 1.7 0 0 0-1.8.3l-.1.1a2 2 0 1 1-2.8-2.8l.1-.1a1.7 1.7 0 0 0 .3-1.8 1.7 1.7 0 0 0-1.5-1H3a2 2 0 1 1 0-4h.1a1.7 1.7 0 0 0 1.5-1.1 1.7 1.7 0 0 0-.3-1.8l-.1-.1a2 2 0 1 1 2.8-2.8l.1.1a1.7 1.7 0 0 0 1.8.3H9a1.7 1.7 0 0 0 1-1.5V3a2 2 0 1 1 4 0v.1a1.7 1.7 0 0 0 1 1.5 1.7 1.7 0 0 0 1.8-.3l.1-.1a2 2 0 1 1 2.8 2.8l-.1.1a1.7 1.7 0 0 0-.3 1.8V9a1.7 1.7 0 0 0 1.5 1H21a2 2 0 1 1 0 4h-.1a1.7 1.7 0 0 0-1.5 1Z"/>'),
    sun: s('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
    moon: s('<path d="M21 12.8A9 9 0 1 1 11.2 3a7 7 0 0 0 9.8 9.8Z"/>'),
    monitor: s('<rect x="2" y="3" width="20" height="14" rx="2"/><path d="M8 21h8M12 17v4"/>'),
    panelRight: s('<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M15 4v16"/>').replace('stroke-width="1.8"', 'stroke-width="1.6"'),
    maximize: s('<path d="M8 3H3v5M16 3h5v5M21 16v5h-5M3 16v5h5"/>'),
    restore: s('<path d="M3 8h5V3M21 8h-5V3M16 21v-5h5M8 21v-5H3"/>'),
    arrowLeft: s('<path d="m14 6-6 6 6 6"/>').replace('stroke-width="1.8"', 'stroke-width="1.6"'),
    arrowRight: s('<path d="m10 6 6 6-6 6"/>').replace('stroke-width="1.8"', 'stroke-width="1.6"'),
    refresh: s('<path d="M20 7v5h-5M4 17v-5h5"/><path d="M6.1 7a7 7 0 0 1 11.6-1L20 9M4 15l2.3 3A7 7 0 0 0 17.9 17"/>').replace('stroke-width="1.8"', 'stroke-width="1.6"'),
    sidebar: s('<rect x="3" y="4" width="18" height="16" rx="2.5"/><path d="M9.5 4v16"/>'),
    send: s('<path d="M12 19V5M5 12l7-7 7 7"/>', 'stroke-width="2.2"'),
    stop: '<svg viewBox="0 0 24 24"><rect x="7" y="7" width="10" height="10" rx="2" fill="currentColor"/></svg>',
    paperclip: s('<path d="m21.4 11.1-9.2 9.2a6 6 0 0 1-8.5-8.5l9.2-9.2a4 4 0 0 1 5.7 5.7l-9.2 9.2a2 2 0 0 1-2.8-2.8l8.5-8.5"/>'),
    image: s('<rect x="3" y="3" width="18" height="18" rx="2"/><circle cx="9" cy="9" r="2"/><path d="m21 15-5-5L5 21"/>'),
    file: s('<path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9Z"/><path d="M14 3v6h6"/>'),
    x: s('<path d="M18 6 6 18M6 6l12 12"/>'),
    check: s('<path d="M20 6 9 17l-5-5"/>', 'stroke-width="2.4"'),
    chevronDown: s('<path d="m6 9 6 6 6-6"/>'),
    chevronRight: s('<path d="m9 6 6 6-6 6"/>'),
    copy: s('<rect x="9" y="9" width="12" height="12" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/>'),
    terminal: s('<path d="m4 17 6-5-6-5M12 19h8"/>'),
    trash: s('<path d="M3 6h18M8 6V4h8v2M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/>'),
    pin: s('<path d="M12 17v5M9 3h6l-1 6 4 4H6l4-4Z"/>'),
    more: s('<circle cx="5" cy="12" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="19" cy="12" r="1"/>', 'stroke-width="2.6"'),
    brain: s('<path d="M9.5 2A2.5 2.5 0 0 0 7 4.5v.2A3 3 0 0 0 4.5 8a3 3 0 0 0 .7 1.9A3.5 3.5 0 0 0 4 13a3.5 3.5 0 0 0 2.5 3.4V17a3 3 0 0 0 3 3 2.5 2.5 0 0 0 2.5-2.5v-13A2.5 2.5 0 0 0 9.5 2Z"/><path d="M14.5 2A2.5 2.5 0 0 1 17 4.5v.2A3 3 0 0 1 19.5 8a3 3 0 0 1-.7 1.9A3.5 3.5 0 0 1 20 13a3.5 3.5 0 0 1-2.5 3.4V17a3 3 0 0 1-3 3 2.5 2.5 0 0 1-2.5-2.5"/>'),
    globe: s('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14 14 0 0 1 0 18M12 3a14 14 0 0 0 0 18"/>'),
    list: s('<path d="M9 6h11M9 12h11M9 18h11"/><path d="m3 6 1 1 2-2M3 12l1 1 2-2M3 18l1 1 2-2"/>'),
    bot: s('<rect x="4" y="8" width="16" height="12" rx="3"/><path d="M12 4v4M9 13h.01M15 13h.01"/>'),
    tool: s('<path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18l3 3 6.3-6.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2.4-.6-.6-2.4Z"/>'),
    pencil: s('<path d="M17 3a2.8 2.8 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/>'),
    eye: s('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12Z"/><circle cx="12" cy="12" r="3"/>'),
    shield: s('<path d="M12 22s8-4 8-10V5l-8-3-8 3v7c0 6 8 10 8 10Z"/>'),
    zap: s('<path d="M13 2 3 14h9l-1 8 10-12h-9Z"/>'),
    gauge: s('<path d="M12 14 16 10"/><path d="M3.3 19a10 10 0 1 1 17.4 0"/>'),
    chatBubble: s('<path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1-4.4A8 8 0 1 1 21 12Z"/>'),
    phone: s('<rect x="7" y="2" width="10" height="20" rx="2.5"/><path d="M11 18h2"/>'),
    pulse: s('<path d="M3 12h4l3-8 4 16 3-8h4"/>'),
    cpu: s('<rect x="5" y="5" width="14" height="14" rx="2"/><path d="M9 9h6v6H9zM9 1v3M15 1v3M9 20v3M15 20v3M20 9h3M20 14h3M1 9h3M1 14h3"/>'),
    at: s('<circle cx="12" cy="12" r="4"/><path d="M16 8v5a3 3 0 0 0 6 0v-1a10 10 0 1 0-4 8"/>'),
    slash: s('<path d="m16 3-8 18"/>'),
    alert: s('<path d="M10.3 3.9 1.8 18a2 2 0 0 0 1.7 3h17a2 2 0 0 0 1.7-3L13.7 3.9a2 2 0 0 0-3.4 0Z"/><path d="M12 9v4M12 17h.01"/>'),
    external: s('<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>'),
    clock: s('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
    map: s('<path d="M9 3 3 6v15l6-3 6 3 6-3V3l-6 3Z"/><path d="M9 3v15M15 6v15"/>'),
    sparkle: s('<path d="M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5 18 18M6 18l2.5-2.5M15.5 8.5 18 6"/>'),
    code: s('<path d="m16 18 6-6-6-6M8 6l-6 6 6 6"/>'),
    bug: s('<path d="M8 2l1.9 1.9M16 2l-1.9 1.9M9 7.1V6a3 3 0 1 1 6 0v1.1"/><path d="M12 20c-3.3 0-6-2.7-6-6v-3a4 4 0 0 1 4-4h4a4 4 0 0 1 4 4v3c0 3.3-2.7 6-6 6ZM12 20v-9M6.5 9 3 7M6 13H2M3 21l3.5-3M17.5 9 21 7M18 13h4M21 21l-3.5-3"/>'),
    flask: s('<path d="M9 3h6M10 3v6L4.5 19a1.5 1.5 0 0 0 1.3 2h12.4a1.5 1.5 0 0 0 1.3-2L14 9V3"/><path d="M7 15h10"/>'),
    users: s('<path d="M16 21v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M22 21v-2a4 4 0 0 0-3-3.9M16 3.1a4 4 0 0 1 0 7.8"/>'),
    film: s('<rect x="2" y="3" width="20" height="18" rx="2"/><path d="M7 3v18M17 3v18M2 8h5M2 16h5M17 8h5M17 16h5"/>'),
    download: s('<path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4M7 10l5 5 5-5M12 15V3"/>'),
    undo: s('<path d="M3 7v6h6"/><path d="M21 17a9 9 0 0 0-15-6.7L3 13"/>'),
    mic: s('<rect x="9" y="2" width="6" height="12" rx="3"/><path d="M5 10a7 7 0 0 0 14 0M12 17v5M8 22h8"/>'),
    alarm: s('<circle cx="12" cy="13" r="8"/><path d="M12 9v4l2 2M5 3 2 6M22 6l-3-3"/>'),
    bell: s('<path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>'),
    windows: s('<rect x="3" y="7" width="14" height="14" rx="2"/><path d="M7 7V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2v10a2 2 0 0 1-2 2h-2"/>'),
    box: s('<path d="M21 8 12 3 3 8v8l9 5 9-5Z"/><path d="m3 8 9 5 9-5M12 13v8"/>'),
    gitPr: s('<circle cx="6" cy="6" r="3"/><circle cx="6" cy="18" r="3"/><circle cx="18" cy="18" r="3"/><path d="M6 9v6M13 6h3a2 2 0 0 1 2 2v7"/>'),
  };

  function crab(cls = '') {
    const O = 'var(--crab)';
    const D = 'var(--crab-dark)';
    const E = 'var(--crab-eye)';
    const L = '#34d399';
    return `<svg class="crab ${cls}" viewBox="0 0 18 14">
      <g class="crab-claw-l"><path d="M5.2 6.8C3.2 6.4 1.6 4.7 2.2 2.4c.3-.9 1.2-1.4 1.8-.8.2.9-.1 1.6.5 2 .6.3.9-.3 1-.9.9.6 1.2 1.8.6 3-.2.4-.5.8-.9 1.1z" fill="${O}"/></g>
      <g class="crab-claw-r"><path d="M12.8 6.8c2-.4 3.6-2.1 3-4.4-.3-.9-1.2-1.4-1.8-.8-.2.9.1 1.6-.5 2-.6.3-.9-.3-1-.9-.9.6-1.2 1.8-.6 3 .2.4.5.8.9 1.1z" fill="${O}"/></g>
      <g class="crab-legs-a"><path d="M5 9.2l-2.3 1.4.5.9 2.3-1.2zm8 0l2.3 1.4-.5.9-2.3-1.2z" fill="${D}"/></g>
      <g class="crab-legs-b"><path d="M6.2 10.6l-1.5 2.1.8.6 1.5-2zm5.6 0l1.5 2.1-.8.6-1.5-2z" fill="${O}"/></g>
      <g class="crab-body">
        <path d="M9 3.6c-1.8-1.4-4.5-.2-4.5 2.8 0 2.7 2.5 4.8 4.5 5.6 2-.8 4.5-2.9 4.5-5.6 0-3-2.7-4.2-4.5-2.8z" fill="${O}"/>
        <path d="M9 3.4c.3-1.3 1.5-2.3 3-2.4-.2 1.3-1.4 2.3-3 2.4z" fill="${L}"/>
        <g class="crab-eyes">
          <circle cx="7.1" cy="6.8" r="0.85" fill="${E}"/><circle cx="7.35" cy="6.55" r="0.28" fill="#fff"/>
          <circle cx="10.9" cy="6.8" r="0.85" fill="${E}"/><circle cx="11.15" cy="6.55" r="0.28" fill="#fff"/>
        </g>
      </g>
    </svg>`;
  }

  window.Icons = icons;
  window.crab = crab;
})();
