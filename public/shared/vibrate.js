const patterns = { listening: 45, success: [70, 65, 70], error: 260 };

export function vibrate(type) {
  navigator.vibrate?.(patterns[type]);
}
