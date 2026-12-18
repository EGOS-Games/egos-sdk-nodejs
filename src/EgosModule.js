/**
 * @file EgosModule.js
 * @description EGOS SDK for Node.js — main module class
 *
 * Handles MQTT connectivity, device registration, credential management,
 * and the complete EGOS module protocol.
 */

import mqtt from 'mqtt';
import { networkInterfaces } from 'os';
import { readFile, writeFile } from 'fs/promises';
import { execFileSync } from 'child_process';
import { resolve as dnsResolve } from 'dns/promises';

/**
 * @typedef {Object} Device
 * @property {string} id - Unique device ID within the module
 * @property {string} type - Device type (button, sensor, led, motor, etc.)
 * @property {string} name - Human-readable name
 * @property {Object} [configuration] - Optional device-specific config
 */

/**
 * @typedef {Object} ModuleConfig
 * @property {string} [moduleId] - Explicit module ID (auto-generated if omitted)
 * @property {string} [modulePrefix='module'] - Prefix for auto-generated ID
 * @property {WifiConfig} [wifi] - WiFi configuration
 * @property {MqttConfig} [mqtt] - MQTT configuration
 */

/**
 * @typedef {Object} WifiConfig
 * @property {string} [defaultSsid='egos'] - Default WiFi SSID
 * @property {string} [defaultPassword='egosegos'] - Default WiFi password
 * @property {boolean} [useNetworkManager=false] - Use nmcli instead of wpa_supplicant
 * @property {string} [configFile='/etc/wpa_supplicant/wpa_supplicant.conf'] - wpa_supplicant config path
 */

/**
 * @typedef {Object} MqttConfig
 * @property {string} [brokerHostname='egos.local'] - Broker hostname
 * @property {string} [brokerIp] - Direct broker IP (skips discovery)
 * @property {number} [brokerPort=1883] - Broker port
 * @property {number} [keepalive=15] - Keepalive interval in seconds
 * @property {number} [reconnectDelay=1000] - Initial reconnect delay in ms
 * @property {number} [maxReconnectDelay=30000] - Max reconnect delay in ms
 */

const DEFAULT_CONFIG = {
    modulePrefix: 'module',
    wifi: {
        defaultSsid: 'egos',
        defaultPassword: 'egosegos',
        useNetworkManager: false,
        configFile: '/etc/wpa_supplicant/wpa_supplicant.conf',
    },
    mqtt: {
        brokerHostname: 'egos.local',
        brokerIp: null,
        brokerPort: 1883,
        keepalive: 15,
        reconnectDelay: 1000,
        maxReconnectDelay: 30000,
    },
};

export class EgosModule {
    /**
     * Create an EGOS module.
     *
     * @param {Object} options
     * @param {ModuleConfig} [options.config] - Module configuration
     * @param {Device[]} [options.devices=[]] - Array of device definitions
     *
     * @example
     * const module = new EgosModule({
     *     config: { modulePrefix: 'my-sensors' },
     *     devices: [
     *         { id: 'sensor1', type: 'sensor', name: 'Temperature' },
     *         { id: 'led1', type: 'led', name: 'Status LED' },
     *     ],
     * });
     */
    constructor({ config = {}, devices = [] } = {}) {
        this._config = {
            ...DEFAULT_CONFIG,
            ...config,
            wifi: { ...DEFAULT_CONFIG.wifi, ...config.wifi },
            mqtt: { ...DEFAULT_CONFIG.mqtt, ...config.mqtt },
        };
        this._devices = devices;

        // Generate module ID
        this._moduleId = this._config.moduleId || `${this._config.modulePrefix}-${this._getMacAddress()}`;

        // Callbacks
        this.onOutputCommand = null;   // (deviceId, command, parameters) => {}
        this.onConfiguration = null;   // (deviceId, config) => {}
        this.onConnected = null;       // () => {}
        this.onDisconnected = null;    // () => {}

        // State
        this._client = null;
        this._connected = false;
        this._reconnectDelay = this._config.mqtt.reconnectDelay;
        this._reconnectTimer = null;
        this._stopped = false;

        console.log(`[egos] Module initialized: ${this._moduleId} (${this._devices.length} devices)`);
    }

    /** The module's unique identifier. */
    get moduleId() {
        return this._moduleId;
    }

    /** Whether the module is connected to the MQTT broker. */
    get isConnected() {
        return this._connected;
    }

    // -------------------------------------------------------------------------
    // Lifecycle
    // -------------------------------------------------------------------------

    /**
     * Start the module. Connects to the MQTT broker and begins operation.
     * Returns a promise that resolves when first connected (or rejects on fatal error).
     */
    async start() {
        this._stopped = false;
        const brokerUrl = await this._resolveBroker();
        this._connect(brokerUrl);
    }

    /**
     * Stop the module and disconnect from the broker.
     */
    stop() {
        console.log(`[egos] Stopping module ${this._moduleId}`);
        this._stopped = true;

        if (this._reconnectTimer) {
            clearTimeout(this._reconnectTimer);
            this._reconnectTimer = null;
        }

        if (this._client) {
            this._client.end(true);
            this._client = null;
        }

        this._connected = false;
    }

    // -------------------------------------------------------------------------
    // Publishing
    // -------------------------------------------------------------------------

    /**
     * Publish an input event from a device.
     *
     * @param {string} deviceId - Device ID (e.g., 'button1')
     * @param {string} command - Command name (e.g., 'changed', 'reading')
     * @param {Object} [parameters={}] - Parameter object
     * @returns {boolean} True if published
     */
    publishInput(deviceId, command, parameters = {}) {
        if (!this._connected || !this._client) return false;

        const topic = `${this._moduleId}/device/${deviceId}/input`;
        const payload = JSON.stringify({ command, parameters });
        this._client.publish(topic, payload, { qos: 0 });
        return true;
    }

    /**
     * Publish a state update for a device.
     *
     * @param {string} deviceId - Device ID
     * @param {Object} state - State object
     * @returns {boolean} True if published
     */
    publishState(deviceId, state) {
        if (!this._connected || !this._client) return false;

        const topic = `${this._moduleId}/device/${deviceId}/state`;
        this._client.publish(topic, JSON.stringify(state), { qos: 0 });
        return true;
    }

    // -------------------------------------------------------------------------
    // MQTT Connection
    // -------------------------------------------------------------------------

    /** @private */
    _connect(brokerUrl) {
        console.log(`[egos] Connecting to ${brokerUrl}`);

        const lwt = JSON.stringify({ id: this._moduleId, status: 'disconnected' });

        this._client = mqtt.connect(brokerUrl, {
            clientId: this._moduleId,
            keepalive: this._config.mqtt.keepalive,
            will: {
                topic: 'client/disconnect',
                payload: lwt,
                qos: 1,
                retain: false,
            },
            reconnectPeriod: 0, // We handle reconnection ourselves
        });

        this._client.on('connect', () => {
            console.log('[egos] Connected to MQTT broker');
            this._connected = true;
            this._reconnectDelay = this._config.mqtt.reconnectDelay;

            this._registerDevices();
            this._subscribeTopics();

            if (this.onConnected) this.onConnected();
        });

        this._client.on('close', () => {
            if (!this._connected) return;
            console.log('[egos] Disconnected from MQTT broker');
            this._connected = false;

            if (this.onDisconnected) this.onDisconnected();

            if (!this._stopped) {
                this._scheduleReconnect();
            }
        });

        this._client.on('error', (err) => {
            console.error('[egos] MQTT error:', err.message);
        });

        this._client.on('message', (topic, payload) => {
            this._handleMessage(topic, payload);
        });
    }

    /** @private */
    _scheduleReconnect() {
        if (this._stopped || this._reconnectTimer) return;

        console.log(`[egos] Reconnecting in ${this._reconnectDelay}ms...`);
        this._reconnectTimer = setTimeout(async () => {
            this._reconnectTimer = null;
            if (this._stopped) return;

            if (this._client) {
                this._client.end(true);
                this._client = null;
            }

            const brokerUrl = await this._resolveBroker();
            this._connect(brokerUrl);

            // Exponential backoff
            this._reconnectDelay = Math.min(
                this._reconnectDelay * 2,
                this._config.mqtt.maxReconnectDelay,
            );
        }, this._reconnectDelay);
    }

    // -------------------------------------------------------------------------
    // Device Registration & Subscriptions
    // -------------------------------------------------------------------------

    /** @private */
    _registerDevices() {
        const payload = JSON.stringify(this._devices.map(d => {
            const obj = { id: d.id, type: d.type, name: d.name };
            if (d.configuration) obj.configuration = d.configuration;
            return obj;
        }));

        this._client.publish('module/register', payload, { qos: 1 });
        console.log(`[egos] Registered ${this._devices.length} devices`);
    }

    /** @private */
    _subscribeTopics() {
        const id = this._moduleId;
        this._client.subscribe(`${id}/device/+/output`, { qos: 1 });
        this._client.subscribe(`${id}/device/+/configuration/set`, { qos: 1 });
        this._client.subscribe(`${id}/credentials/set`, { qos: 1 });
        this._client.subscribe(`${id}/credentials/reset`, { qos: 1 });
        console.log('[egos] Subscribed to command topics');
    }

    // -------------------------------------------------------------------------
    // Message Handling
    // -------------------------------------------------------------------------

    /** @private */
    _handleMessage(topic, payload) {
        if (topic.endsWith('/credentials/set')) {
            this._handleCredentialsSet(payload);
        } else if (topic.endsWith('/credentials/reset')) {
            this._handleCredentialsReset();
        } else if (topic.endsWith('/configuration/set')) {
            this._handleConfiguration(topic, payload);
        } else if (topic.endsWith('/output')) {
            this._handleOutputCommand(topic, payload);
        }
    }

    /** @private */
    _handleOutputCommand(topic, payload) {
        if (!this.onOutputCommand) return;

        const deviceId = this._extractDeviceId(topic);
        if (!deviceId) return;

        try {
            const data = JSON.parse(payload.toString());
            this.onOutputCommand(deviceId, data.command, data.parameters);
        } catch {
            console.warn('[egos] Invalid JSON in output command');
        }
    }

    /** @private */
    _handleConfiguration(topic, payload) {
        if (!this.onConfiguration) return;

        const deviceId = this._extractDeviceId(topic);
        if (!deviceId) return;

        try {
            const data = JSON.parse(payload.toString());
            this.onConfiguration(deviceId, data);
        } catch {
            console.warn('[egos] Invalid JSON in configuration message');
        }
    }

    /** @private */
    _handleCredentialsSet(payload) {
        try {
            const { ssid, password } = JSON.parse(payload.toString());
            if (!ssid || !password) {
                console.warn('[egos] Invalid credentials: missing ssid or password');
                return;
            }

            console.log(`[egos] Received new WiFi credentials (SSID: ${ssid})`);
            this._saveWifiCredentials(ssid, password);
        } catch {
            console.warn('[egos] Invalid JSON in credentials message');
        }
    }

    /** @private */
    _handleCredentialsReset() {
        console.log('[egos] Resetting WiFi credentials to defaults');
        const { defaultSsid, defaultPassword } = this._config.wifi;
        this._saveWifiCredentials(defaultSsid, defaultPassword);
    }

    // -------------------------------------------------------------------------
    // WiFi Credential Management
    // -------------------------------------------------------------------------

    /** @private */
    async _saveWifiCredentials(ssid, password) {
        const { useNetworkManager, configFile } = this._config.wifi;

        if (useNetworkManager) {
            try {
                // Delete existing connection if present
                try {
                    execFileSync('nmcli', ['connection', 'delete', ssid], { stdio: 'ignore' });
                } catch { /* ignore if doesn't exist */ }

                execFileSync('nmcli', ['device', 'wifi', 'connect', ssid, 'password', password], {
                    stdio: 'ignore',
                    timeout: 30000,
                });
                console.log('[egos] WiFi credentials saved via NetworkManager');
            } catch (e) {
                console.error('[egos] Failed to save WiFi via NetworkManager:', e.message);
            }
        } else {
            try {
                let existing = '';
                try {
                    existing = await readFile(configFile, 'utf-8');
                } catch { /* file doesn't exist yet */ }

                // Keep header lines, replace network block
                const headerLines = [];
                for (const line of existing.split('\n')) {
                    if (line.trim().startsWith('network=')) break;
                    headerLines.push(line);
                }

                const networkBlock = [
                    'network={',
                    `    ssid="${ssid}"`,
                    `    psk="${password}"`,
                    '    key_mgmt=WPA-PSK',
                    '}',
                ].join('\n');

                const content = headerLines.join('\n') + '\n' + networkBlock + '\n';
                await writeFile(configFile, content, 'utf-8');
                console.log(`[egos] WiFi credentials saved to ${configFile}`);

                // Reconfigure wpa_supplicant
                try {
                    execFileSync('wpa_cli', ['-i', 'wlan0', 'reconfigure'], {
                        stdio: 'ignore',
                        timeout: 10000,
                    });
                } catch { /* may not be available */ }

            } catch (e) {
                console.error('[egos] Failed to save WiFi credentials:', e.message);
            }
        }
    }

    // -------------------------------------------------------------------------
    // Broker Discovery
    // -------------------------------------------------------------------------

    /** @private */
    async _resolveBroker() {
        const { brokerIp, brokerHostname, brokerPort } = this._config.mqtt;

        // 1. Direct IP
        if (brokerIp) {
            return `mqtt://${brokerIp}:${brokerPort}`;
        }

        // 2. DNS/mDNS resolution of hostname
        try {
            const addresses = await dnsResolve(brokerHostname);
            if (addresses.length > 0) {
                console.log(`[egos] Resolved ${brokerHostname} -> ${addresses[0]}`);
                return `mqtt://${addresses[0]}:${brokerPort}`;
            }
        } catch {
            console.warn(`[egos] Could not resolve ${brokerHostname}`);
        }

        // 3. Default gateway (EGOS network: controller is the gateway)
        const gateway = this._getDefaultGateway();
        if (gateway) {
            console.log(`[egos] Using default gateway as broker: ${gateway}`);
            return `mqtt://${gateway}:${brokerPort}`;
        }

        // 4. Fallback to hostname
        return `mqtt://${brokerHostname}:${brokerPort}`;
    }

    // -------------------------------------------------------------------------
    // Helpers
    // -------------------------------------------------------------------------

    /** @private */
    _extractDeviceId(topic) {
        const parts = topic.split('/');
        const deviceIdx = parts.indexOf('device');
        return (deviceIdx >= 0 && deviceIdx + 1 < parts.length)
            ? parts[deviceIdx + 1]
            : null;
    }

    /** @private */
    _getMacAddress() {
        const interfaces = networkInterfaces();
        for (const iface of Object.values(interfaces)) {
            for (const addr of iface) {
                if (!addr.internal && addr.mac && addr.mac !== '00:00:00:00:00:00') {
                    return addr.mac.replace(/:/g, '').toUpperCase();
                }
            }
        }
        // Fallback: random ID
        return Math.random().toString(16).slice(2, 14).toUpperCase().padEnd(12, '0');
    }

    /** @private */
    _getDefaultGateway() {
        try {
            const output = execFileSync('ip', ['route', 'show', 'default'], {
                encoding: 'utf-8',
                timeout: 5000,
                stdio: ['pipe', 'pipe', 'ignore'],
            });
            const match = output.match(/default via (\d+\.\d+\.\d+\.\d+)/);
            return match ? match[1] : null;
        } catch {
            return null;
        }
    }
}
