/**
 * EGOS SDK Example — Basic Buttons
 *
 * Demonstrates a simple EGOS module with 4 buttons and 1 LED on a Raspberry Pi.
 * Buttons publish press/release events. The LED is controlled via output commands.
 *
 * Hardware:
 *   - 4 buttons on GPIO 4, 5, 6, 7 (active low with internal pull-up)
 *   - 1 LED on GPIO 8 (active high)
 *
 * Requirements:
 *   npm install
 *   npm install onoff  (for GPIO support)
 */

import { EgosModule } from '../src/index.js';

// --------------------------------------------------------------------------
// Device Definitions
// --------------------------------------------------------------------------

const devices = [
    { id: 'button1', type: 'button', name: 'Button 1' },
    { id: 'button2', type: 'button', name: 'Button 2' },
    { id: 'button3', type: 'button', name: 'Button 3' },
    { id: 'button4', type: 'button', name: 'Button 4' },
    { id: 'led1', type: 'led', name: 'Status LED' },
];

// --------------------------------------------------------------------------
// Module Setup
// --------------------------------------------------------------------------

const module = new EgosModule({
    config: { modulePrefix: 'basic-buttons' },
    devices,
});

// --------------------------------------------------------------------------
// Output Command Handler
// --------------------------------------------------------------------------

let led = null;

module.onOutputCommand = (deviceId, command, parameters) => {
    console.log(`Command: device=${deviceId}, command=${command}, params=${JSON.stringify(parameters)}`);

    if (deviceId === 'led1' && command === 'setState' && parameters) {
        const on = parameters.state === 'on';
        if (led) {
            led.writeSync(on ? 1 : 0);
        }
        console.log(`LED ${on ? 'ON' : 'OFF'}`);
    }
};

module.onConnected = () => {
    console.log(`Connected to EGOS! Module ID: ${module.moduleId}`);
};

// --------------------------------------------------------------------------
// GPIO Setup (optional — requires onoff)
// --------------------------------------------------------------------------

let hasGpio = false;

try {
    const { Gpio } = await import('onoff');
    hasGpio = true;

    const BUTTON_PINS = [4, 5, 6, 7];
    const LED_PIN = 8;

    // Setup LED
    led = new Gpio(LED_PIN, 'out');

    // Setup buttons with edge detection
    BUTTON_PINS.forEach((pin, i) => {
        const deviceId = `button${i + 1}`;
        const button = new Gpio(pin, 'in', 'both', { debounceTimeout: 50 });

        button.watch((err, value) => {
            if (err) return;
            const pressed = value === 0; // Active low
            module.publishInput(deviceId, 'changed', { pressed });
            console.log(`${deviceId} ${pressed ? 'PRESSED' : 'RELEASED'}`);
        });
    });

    // Cleanup on exit
    process.on('SIGINT', () => {
        console.log('Cleaning up GPIO...');
        led.unexport();
        module.stop();
        process.exit(0);
    });
} catch {
    console.log('onoff not installed — running in simulation mode');
}

// --------------------------------------------------------------------------
// Start
// --------------------------------------------------------------------------

console.log('Starting EGOS Basic Buttons Example...');
await module.start();

if (!hasGpio) {
    // Simulation mode: publish fake button events
    setTimeout(() => {
        for (let i = 1; i <= 4; i++) {
            setTimeout(() => {
                module.publishInput(`button${i}`, 'changed', { pressed: true });
                console.log(`button${i} PRESSED (simulated)`);
                setTimeout(() => {
                    module.publishInput(`button${i}`, 'changed', { pressed: false });
                    console.log(`button${i} RELEASED (simulated)`);
                }, 500);
            }, (i - 1) * 1000);
        }
    }, 3000);
}
