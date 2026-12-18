# EGOS SDK for Node.js

A Node.js SDK for building EGOS hardware modules on Raspberry Pi (or any Node.js-capable device). Handles MQTT connectivity, device registration, credential management, and the complete EGOS module protocol.

## Quick Start

```js
import { EgosModule } from 'egos-sdk-nodejs';

const module = new EgosModule({
    config: { modulePrefix: 'my-module' },
    devices: [
        { id: 'button1', type: 'button', name: 'Button 1' },
        { id: 'led1', type: 'led', name: 'Status LED' },
    ],
});

module.onOutputCommand = (deviceId, command, parameters) => {
    console.log(`Command for ${deviceId}: ${command}`);
};

await module.start();

// Publish input events from your hardware logic:
module.publishInput('button1', 'changed', { pressed: true });
```

## Installation

```bash
npm install egos-sdk-nodejs

# With GPIO support (Raspberry Pi):
npm install onoff
```

Or clone from the repository:

```bash
git clone https://github.com/EGOS-Games/egos-sdk-nodejs.git
cd egos-sdk-nodejs
npm install
```

## Configuration

```js
const module = new EgosModule({
    config: {
        modulePrefix: 'my-sensors',        // Auto-generates ID: "my-sensors-{MAC}"
        // moduleId: 'explicit-id-001',    // Or set an explicit ID
        wifi: {
            defaultSsid: 'egos',
            defaultPassword: 'egosegos',
            useNetworkManager: true,        // Use nmcli instead of wpa_supplicant
        },
        mqtt: {
            brokerHostname: 'egos.local',
            // brokerIp: '192.168.1.100',  // Skip discovery
            brokerPort: 1883,
            keepalive: 15,
        },
    },
    devices: [...],
});
```

### Default Values

| Field | Default | Description |
|-------|---------|-------------|
| `modulePrefix` | `'module'` | Prefix for auto-generated module ID |
| `wifi.defaultSsid` | `'egos'` | Default WiFi SSID |
| `wifi.defaultPassword` | `'egosegos'` | Default WiFi password |
| `wifi.useNetworkManager` | `false` | Use nmcli instead of wpa_supplicant |
| `mqtt.brokerHostname` | `'egos.local'` | MQTT broker hostname |
| `mqtt.brokerIp` | `null` | Direct broker IP (skips discovery) |
| `mqtt.brokerPort` | `1883` | MQTT broker port |
| `mqtt.keepalive` | `15` | MQTT keepalive in seconds |
| `mqtt.reconnectDelay` | `1000` | Initial reconnect delay in ms |
| `mqtt.maxReconnectDelay` | `30000` | Max reconnect delay in ms |

### Module ID

Auto-generated as `{modulePrefix}-{MAC_ADDRESS}` or set explicitly via `moduleId`. The ID is used as the MQTT client ID (the controller identifies modules by client ID).

## Defining Devices

```js
const devices = [
    { id: 'button1', type: 'button', name: 'Button 1' },
    { id: 'sensor1', type: 'sensor', name: 'Temperature', configuration: { unit: 'celsius' } },
    { id: 'motor1', type: 'motor', name: 'Door Motor' },
];
```

- **id** — Unique within the module, used in MQTT topics
- **type** — Device type: `button`, `sensor`, `led`, `motor`, `neopixel`, `keypad`, `lcd`, `switch`, `dmx`, etc.
- **name** — Human-readable name shown in EGOS Studio
- **configuration** — Optional object for device-specific config

## Publishing Events

```js
// Button press
module.publishInput('button1', 'changed', { pressed: true });

// Sensor reading
module.publishInput('sensor1', 'reading', { temperature: 23.5 });

// State update
module.publishState('led1', { power: true, brightness: 100 });
```

Both methods return `false` if not connected.

## Handling Commands

```js
module.onOutputCommand = (deviceId, command, parameters) => {
    if (deviceId === 'led1' && command === 'setState') {
        const on = parameters?.state === 'on';
        led.writeSync(on ? 1 : 0);
    }

    if (deviceId === 'motor1' && command === 'forward') {
        motor.setSpeed(parameters?.speed || 50);
    }
};

module.onConfiguration = (deviceId, config) => {
    console.log(`Config update for ${deviceId}:`, config);
};

module.onConnected = () => console.log(`Connected! ID: ${module.moduleId}`);
module.onDisconnected = () => console.log('Disconnected');
```

## Connection Behavior

1. **Broker discovery** — Direct IP > hostname resolution > default gateway > fallback
2. **Auto-reconnect** — Exponential backoff from 1s to 30s
3. **Device registration** — Automatic on every MQTT connect
4. **Credential provisioning** — Controller can update WiFi via MQTT (supports NetworkManager and wpa_supplicant)
5. **Last will** — Broker notifies controller on ungraceful disconnect

## WiFi Credential Provisioning

The EGOS controller can remotely update WiFi credentials:

- **Set**: Controller publishes `{"ssid":"MyWiFi","password":"MyPass"}` to `{moduleId}/credentials/set`
- **Reset**: Controller publishes to `{moduleId}/credentials/reset`

The SDK saves credentials via NetworkManager (`nmcli`) or wpa_supplicant config file, depending on your `wifi.useNetworkManager` setting.

## MQTT Topics

| Direction | Topic | QoS | Payload |
|-----------|-------|-----|---------|
| Publish | `module/register` | 1 | Device array JSON |
| Publish | `{moduleId}/device/{deviceId}/input` | 0 | `{"command":"...","parameters":{...}}` |
| Publish | `{moduleId}/device/{deviceId}/state` | 0 | State JSON |
| Subscribe | `{moduleId}/device/+/output` | 1 | `{"command":"...","parameters":{...}}` |
| Subscribe | `{moduleId}/device/+/configuration/set` | 1 | Config JSON |
| Subscribe | `{moduleId}/credentials/set` | 1 | `{"ssid":"...","password":"..."}` |
| Subscribe | `{moduleId}/credentials/reset` | 1 | (empty) |
| Last Will | `client/disconnect` | 1 | `{"id":"...","status":"disconnected"}` |

## Example

See `examples/basic-buttons.js` for a complete example with GPIO support:

```bash
node examples/basic-buttons.js
```

## EGOS Module Protocol Guide (Build Without the SDK)

You don't need this SDK to build an EGOS module. Any device that speaks MQTT can be a module — Arduino, Raspberry Pi, Python script, Node.js app, or anything else. Here's the complete protocol.

### 1. Connect to the MQTT Broker

The EGOS controller runs an MQTT broker (Aedes). Connect to it on port **1883**. On the default EGOS network, the broker is the gateway (the Raspberry Pi running the controller). On other networks, the broker is discoverable via mDNS at `egos.local`.

**Your MQTT client ID must be your module ID.** The controller identifies modules by client ID.

### 2. Generate a Module ID

Your module ID must be unique. The convention is `{type}-{identifier}`, e.g.:
- `my-buttons-001`
- `sensor-module-AABBCCDDEEFF` (using MAC address)
- `custom-puzzle-room3`

### 3. Set a Last Will

Configure your MQTT client's Last Will and Testament so the controller detects disconnections:

- **Topic:** `client/disconnect`
- **Payload:** `{"id":"your-module-id","status":"disconnected"}`
- **QoS:** 1
- **Retain:** false

### 4. Register Your Devices

On connect, publish a JSON array of your devices:

- **Topic:** `module/register`
- **QoS:** 1
- **Payload:**

```json
[
  {
    "id": "button1",
    "type": "button",
    "name": "Button 1"
  },
  {
    "id": "led1",
    "type": "led",
    "name": "Status LED",
    "configuration": {
      "color": "red"
    }
  }
]
```

Each device needs:
- `id` — unique within your module (used in topic paths)
- `type` — device type: `button`, `sensor`, `led`, `motor`, `neopixel`, `keypad`, `lcd`, `switch`, `dmx`, `speaker`, `camera`, etc.
- `name` — human-readable name shown in EGOS Studio
- `configuration` — (optional) device-specific config object

### 5. Subscribe to Command Topics

Subscribe to receive commands from the controller:

```
{moduleId}/device/+/output                 — Output commands (QoS 1)
{moduleId}/device/+/configuration/set      — Configuration updates (QoS 1)
{moduleId}/credentials/set                 — WiFi credential provisioning (QoS 1)
{moduleId}/credentials/reset               — Reset credentials (QoS 1)
```

The `+` is an MQTT single-level wildcard matching any device ID.

### 6. Handle Output Commands

When the controller sends a command, you receive a message on `{moduleId}/device/{deviceId}/output`:

```json
{
  "command": "setState",
  "parameters": {
    "state": "on"
  }
}
```

Parse the `command` string and `parameters` object, then act on them. Common commands by device type:

| Device Type | Commands |
|-------------|----------|
| `led` | `setState` (state: "on"/"off") |
| `motor` | `forward`, `reverse`, `stop` (speed, duration) |
| `neopixel` | `setColor` (pixel, red, green, blue) |
| `lcd` | `write` (line, char, text), `clear` |
| `dmx` | `setChannel`, `setChannels`, `blackout`, `restore` |

### 7. Publish Input Events

When a device's state changes (button pressed, sensor reading, etc.), publish to:

- **Topic:** `{moduleId}/device/{deviceId}/input`
- **QoS:** 0
- **Payload:**

```json
{
  "command": "changed",
  "parameters": {
    "pressed": true
  }
}
```

Common input event patterns:

```json
// Button press/release
{"command": "changed", "parameters": {"pressed": true}}

// Sensor reading
{"command": "reading", "parameters": {"temperature": 23.5, "humidity": 65}}

// Keypad key press
{"command": "keyPress", "parameters": {"key": "5"}}

// QR/RFID scan
{"command": "scanned", "parameters": {"value": "ABC123"}}
```

### 8. Publish State Updates (Optional)

Publish current device state to:

- **Topic:** `{moduleId}/device/{deviceId}/state`
- **QoS:** 0
- **Payload:** Your device state as JSON

### 9. Handle Credential Provisioning (Optional)

If you want the controller to manage your WiFi credentials:

**On `{moduleId}/credentials/set`:**
```json
{"ssid": "MyWiFi", "password": "MyPassword"}
```
Save these credentials and reconnect to the new network.

**On `{moduleId}/credentials/reset`:**
Clear saved credentials and revert to defaults.

### Complete Topic Reference

| Direction | Topic | QoS | Payload |
|-----------|-------|-----|---------|
| Publish | `module/register` | 1 | Device array JSON |
| Publish | `{moduleId}/device/{deviceId}/input` | 0 | `{"command":"...","parameters":{...}}` |
| Publish | `{moduleId}/device/{deviceId}/state` | 0 | State JSON |
| Subscribe | `{moduleId}/device/+/output` | 1 | `{"command":"...","parameters":{...}}` |
| Subscribe | `{moduleId}/device/+/configuration/set` | 1 | Config JSON |
| Subscribe | `{moduleId}/credentials/set` | 1 | `{"ssid":"...","password":"..."}` |
| Subscribe | `{moduleId}/credentials/reset` | 1 | (empty) |
| Last Will | `client/disconnect` | 1 | `{"id":"...","status":"disconnected"}` |

### Minimal Node.js Example

```js
import mqtt from 'mqtt';

const MODULE_ID = 'my-node-module-001';
const DEVICES = [
    { id: 'sensor1', type: 'sensor', name: 'Temperature Sensor' },
];

const client = mqtt.connect('mqtt://egos.local:1883', {
    clientId: MODULE_ID,
    will: {
        topic: 'client/disconnect',
        payload: JSON.stringify({ id: MODULE_ID, status: 'disconnected' }),
        qos: 1,
    },
});

client.on('connect', () => {
    client.publish('module/register', JSON.stringify(DEVICES), { qos: 1 });
    client.subscribe(`${MODULE_ID}/device/+/output`, { qos: 1 });
});

client.on('message', (topic, payload) => {
    const data = JSON.parse(payload.toString());
    console.log(`Command: ${data.command}, Params:`, data.parameters);
});

// Publish a sensor reading
client.publish(`${MODULE_ID}/device/sensor1/input`,
    JSON.stringify({ command: 'reading', parameters: { temperature: 22.5 } }));
```

## Requirements

- Node.js >= 18
- onoff (optional, for Raspberry Pi GPIO)
