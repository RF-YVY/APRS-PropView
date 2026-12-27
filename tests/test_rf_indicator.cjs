const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const source = fs.readFileSync(path.join(__dirname, '../static/js/app.js'), 'utf8');
function dashboardIndicator(status, isConnected = true) {
    const chip = { classList: { remove() {}, add(state) { chip.state = state; } } };
    const label = {};
    const context = {
        window: { pvWebSocket: { isConnected } },
        document: { getElementById: id => id === 'rf-chip' ? chip : label },
        status,
    };
    const functions = ['updateRfIndicator', 'formatRfInterfaceSummary'].map(name => {
        const start = source.indexOf('    function ' + name + '(');
        return source.slice(start, source.indexOf('\n    function ', start + 1));
    });
    vm.runInNewContext(functions.join('\n') + '\nupdateRfIndicator(status);', context);
    return [chip.state, label.textContent, chip.title];
}

test('public dashboard uses aggregate RF status when port details are private', () => {
    assert.deepEqual(dashboardIndicator({rf_connected: true}), ['online', 'Connected', 'RF TNC: connected']);
    assert.equal(dashboardIndicator({rf_connected: false})[1], 'Disconnected');
    assert.equal(dashboardIndicator({rf_connected: true}, false)[1], 'Retrying');
});

test('operator dashboard distinguishes connected, retrying and absent external ports', () => {
    const port = { name: 'SoundModem', connected: true };
    assert.deepEqual(dashboardIndicator({rf_interfaces: [port]}), ['online', 'Connected', 'SoundModem: connected']);
    assert.equal(dashboardIndicator({rf_interfaces: [{...port, connected: false, connection_state: 'reconnecting'}]})[1], 'Retrying');
    assert.equal(dashboardIndicator({rf_interfaces: []})[1], 'No ports');
});
