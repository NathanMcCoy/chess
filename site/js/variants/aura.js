// Aura chess: standard chess, rule for rule. Only the page differs: a really good or really cool move
// gets an animation (js/aura.js judges it, js/boards/aurafx.js draws it).
import chess from './chess.js';

export default { ...chess, id: 'aura', name: 'Aura chess' };
