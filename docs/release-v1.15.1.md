# APRS PropView v1.15.1 - Modem transmit reliability and RF port status

December 26, 2026

- The built-in modem remembers the saved RF transmit setting when reception restarts or channel-wait settings change.
- An audio underrun or oversized packet no longer disables subsequent transmissions. The transmit watchdog still stops stalled audio.
- The public dashboard now shows the RF connection state when individual port details are hidden.
- RF Ports settings and Help now remind operators to save and restart PropView after changing external serial or TCP ports.
