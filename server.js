/**
 * SERVIDOR WEBHOOK WHATSAPP CLOUD API, BLOQUEO TEMPORAL, SUPABASE & BOLETOS
 * Empresa: MOVEXA (Teziutlán ↔ Puebla)
 * Archivo: server.js
 */

require('dotenv').config();
const express = require('express');
const axios = require('axios');
const QRCode = require('qrcode');

const app = express();
app.use(express.json({ limit: '5mb' }));
app.use(express.static(__dirname));

app.use((req, res, next) => {
    res.header('Access-Control-Allow-Origin', '*');
    res.header('Access-Control-Allow-Headers', 'Origin, X-Requested-With, Content-Type, Accept, x-reset-pin');
    res.header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS');
    if (req.method === 'OPTIONS') return res.sendStatus(200);
    next();
});

const PORT = process.env.PORT || 3000;
const OWNER_PIN = String(process.env.OWNER_PIN || '2026').trim();
const DRIVER_PIN = String(process.env.DRIVER_PIN || '1234').trim();
const RESET_PIN = String(process.env.RESET_PIN || '9090').trim();
const SHEETS_WEBHOOK_URL = String(process.env.SHEETS_WEBHOOK_URL || '').trim();
const VERIFY_TOKEN = process.env.WEBHOOK_VERIFY_TOKEN || 'teziutlan_puebla_token_2026';
const WHATSAPP_TOKEN = process.env.WHATSAPP_TOKEN;
const PHONE_NUMBER_ID = process.env.WHATSAPP_PHONE_ID;

const SUPABASE_BASE = (process.env.SUPABASE_URL || 'https://shjhxmnfhvzftiuktprw.supabase.co')
    .replace(/\/rest\/v1\/?$/, '')
    .replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_KEY;

const PRECIO_BOLETO = 200.00;
const TARIFA_BOLETO = "$200.00 MXN";
const HOLD_DURATION_MS = 3 * 60 * 1000; // 3 minutos de apartado temporal

const DATOS_PAGO = `
💳 *DATOS DE PAGO Y DEPÓSITO - MOVEXA*
---------------------------------------
• *Banco:* BBVA Bancomer
• *Cuenta CLABE:* 012 680 015 489 302 119
• *Titular:* MOVEXA Transporte Express
• *Pago en OXXO:* Depositar a tarjeta BBVA: 4152 3138 9012 3456

⚠️ *Nota:* Dispones de 30 minutos para enviar tu comprobante por este chat.
`;

const CORRIDA_MAP = {
    'TEZ-PUE-0500': { origen: 'Teziutlán', destino: 'Puebla', hora: '05:00:00', unidadId: 2, label: '05:00 AM (Teziutlán ➔ Puebla)' },
    'TEZ-PUE-0800': { origen: 'Teziutlán', destino: 'Puebla', hora: '08:00:00', unidadId: 1, label: '08:00 AM (Teziutlán ➔ Puebla)' },
    'TEZ-PUE-1100': { origen: 'Teziutlán', destino: 'Puebla', hora: '11:00:00', unidadId: 2, label: '11:00 AM (Teziutlán ➔ Puebla)' },
    'TEZ-PUE-2000': { origen: 'Teziutlán', destino: 'Puebla', hora: '20:00:00', unidadId: 1, label: '08:00 PM (Teziutlán ➔ Puebla)' },
    'PUE-TEZ-0500': { origen: 'Puebla', destino: 'Teziutlán', hora: '05:00:00', unidadId: 1, label: '05:00 AM (Puebla ➔ Teziutlán)' },
    'PUE-TEZ-0800': { origen: 'Puebla', destino: 'Teziutlán', hora: '08:00:00', unidadId: 2, label: '08:00 AM (Puebla ➔ Teziutlán)' },
    'PUE-TEZ-1100': { origen: 'Puebla', destino: 'Teziutlán', hora: '11:00:00', unidadId: 1, label: '11:00 AM (Puebla ➔ Teziutlán)' },
    'PUE-TEZ-1400': { origen: 'Puebla', destino: 'Teziutlán', hora: '14:00:00', unidadId: 2, label: '02:00 PM (Puebla ➔ Teziutlán)' },
    'PUE-TEZ-1700': { origen: 'Puebla', destino: 'Teziutlán', hora: '17:00:00', unidadId: 1, label: '05:00 PM (Puebla ➔ Teziutlán)' },
    'PUE-TEZ-2000': { origen: 'Puebla', destino: 'Teziutlán', hora: '20:00:00', unidadId: 2, label: '08:00 PM (Puebla ➔ Teziutlán)' }
};

const REMINDER_TEMPLATE_NAME = String(process.env.WHATSAPP_REMINDER_TEMPLATE || '').trim();

// Bloqueos temporales en memoria: key = `${fecha}_${corrida}_${asiento}` -> { sessionId, expiresAt }
const seatHolds = new Map();
// Cache temporal de imágenes completas del boleto para enviarlas por WhatsApp
const ticketImages = new Map();

function cleanExpiredHolds() {
    const now = Date.now();
    for (const [key, val] of seatHolds.entries()) {
        if (val.expiresAt <= now) seatHolds.delete(key);
    }
}

function getTodayMexico() {
    return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Mexico_City' }).format(new Date());
}

function formatMexicanPhone(phone) {
    if (!phone) return phone;
    let clean = phone.toString().replace(/[^0-9]/g, '');
    if (clean.startsWith('521') && clean.length === 13) {
        clean = '52' + clean.substring(3);
    }
    return clean;
}

function supaHeaders(extra = {}) {
    return {
        'apikey': SUPABASE_KEY,
        'Authorization': `Bearer ${SUPABASE_KEY}`,
        'Content-Type': 'application/json',
        ...extra
    };
}

async function getOrCreateViaje(scheduleCode, fecha) {
    const info = CORRIDA_MAP[scheduleCode];
    if (!info) throw new Error(`Corrida inválida: ${scheduleCode}`);

    const corrResp = await axios.get(
        `${SUPABASE_BASE}/rest/v1/corridas?origen=eq.${encodeURIComponent(info.origen)}&destino=eq.${encodeURIComponent(info.destino)}&hora_salida=eq.${encodeURIComponent(info.hora)}&select=id`,
        { headers: supaHeaders() }
    );
    let corridaId = corrResp.data?.[0]?.id;
    if (!corridaId) {
        const insCorr = await axios.post(
            `${SUPABASE_BASE}/rest/v1/corridas`,
            { origen: info.origen, destino: info.destino, hora_salida: info.hora, activa: true },
            { headers: supaHeaders({ 'Prefer': 'return=representation' }) }
        );
        corridaId = insCorr.data[0].id;
    }

    const viajeResp = await axios.get(
        `${SUPABASE_BASE}/rest/v1/viajes_diarios?corrida_id=eq.${corridaId}&fecha=eq.${fecha}&select=id,unidad_id`,
        { headers: supaHeaders() }
    );
    if (viajeResp.data?.[0]) return viajeResp.data[0];

    let unidadId = info.unidadId;
    const uResp = await axios.get(`${SUPABASE_BASE}/rest/v1/unidades?select=id&order=id.asc`, { headers: supaHeaders() });
    const unidades = uResp.data || [];
    if (unidades.length > 0 && !unidades.some(u => u.id === unidadId)) {
        unidadId = unidades[0].id;
    }

    const insViaje = await axios.post(
        `${SUPABASE_BASE}/rest/v1/viajes_diarios`,
        { corrida_id: corridaId, unidad_id: unidadId, fecha: fecha, estatus: 'PROGRAMADO' },
        { headers: supaHeaders({ 'Prefer': 'return=representation' }) }
    );
    return insViaje.data[0];
}

// =============================================================================
// ENDPOINTS API: DISPONIBILIDAD, BLOQUEO TEMPORAL, RESERVA Y BOLETOS
// =============================================================================

app.get('/api/asientos', async (req, res) => {
    try {
        cleanExpiredHolds();
        const scheduleCode = req.query.corrida || 'TEZ-PUE-0500';
        const fecha = req.query.fecha || getTodayMexico();
        const sessionId = req.query.sessionId || '';
        const viaje = await getOrCreateViaje(scheduleCode, fecha);

        const rResp = await axios.get(
            `${SUPABASE_BASE}/rest/v1/reservaciones?viaje_id=eq.${viaje.id}&select=numero_asiento,estatus_pago`,
            { headers: supaHeaders() }
        );
        const ocupados = (rResp.data || []).map(r => r.numero_asiento);

        // Asientos apartados temporalmente por OTROS usuarios
        const prefix = `${fecha}_${scheduleCode}_`;
        const retenidos = [];
        for (const [key, val] of seatHolds.entries()) {
            if (key.startsWith(prefix) && val.sessionId !== sessionId) {
                const seatNum = Number(key.replace(prefix, ''));
                if (!ocupados.includes(seatNum)) retenidos.push(seatNum);
            }
        }

        return res.json({ ok: true, viajeId: viaje.id, ocupados, retenidos });
    } catch (err) {
        console.error('❌ Error en GET /api/asientos:', err.response?.data || err.message);
        return res.status(500).json({ ok: false, error: 'No se pudo consultar disponibilidad' });
    }
});

// Bloquear temporalmente un asiento mientras el usuario llena sus datos
app.post('/api/apartar-temporal', (req, res) => {
    cleanExpiredHolds();
    const { corrida, fecha, asiento, sessionId } = req.body;
    if (!corrida || !asiento || !sessionId) {
        return res.status(400).json({ ok: false, error: 'Datos incompletos.' });
    }
    const fechaViaje = fecha || getTodayMexico();
    const key = `${fechaViaje}_${corrida}_${Number(asiento)}`;
    const existing = seatHolds.get(key);

    if (existing && existing.sessionId !== sessionId) {
        return res.status(409).json({ ok: false, error: `El asiento #${asiento} está siendo seleccionado por otra persona en este momento.` });
    }

    const expiresAt = Date.now() + HOLD_DURATION_MS;
    seatHolds.set(key, { sessionId, expiresAt });
    return res.json({ ok: true, expiresAt });
});

// Liberar un asiento temporal si el usuario lo desmarca o cambia de corrida
app.post('/api/liberar-temporal', (req, res) => {
    const { corrida, fecha, asientos, sessionId } = req.body;
    const fechaViaje = fecha || getTodayMexico();
    const list = Array.isArray(asientos) ? asientos : [asientos];
    list.forEach(a => {
        if (!a) return;
        const key = `${fechaViaje}_${corrida}_${Number(a)}`;
        const existing = seatHolds.get(key);
        if (existing && (!sessionId || existing.sessionId === sessionId)) {
            seatHolds.delete(key);
        }
    });
    return res.json({ ok: true });
});

// Guardar 1 o varios asientos en Supabase
app.post('/api/reservar', async (req, res) => {
    try {
        cleanExpiredHolds();
        const { nombre, telefono, corrida, asiento, asientos, paradaId, fecha, sessionId } = req.body;
        const seatList = Array.isArray(asientos) && asientos.length > 0
            ? asientos.map(Number)
            : (asiento ? [Number(asiento)] : []);

        if (!nombre || !corrida || seatList.length === 0) {
            return res.status(400).json({ ok: false, error: 'Faltan datos obligatorios.' });
        }

        const fechaViaje = fecha || getTodayMexico();

        // Validar que ningún asiento esté retenido por otra sesión
        for (const num of seatList) {
            const key = `${fechaViaje}_${corrida}_${num}`;
            const hold = seatHolds.get(key);
            if (hold && sessionId && hold.sessionId !== sessionId) {
                return res.status(409).json({ ok: false, error: `El asiento #${num} está apartado temporalmente por otro pasajero.` });
            }
        }

        const viaje = await getOrCreateViaje(corrida, fechaViaje);
        const telLimpio = formatMexicanPhone(telefono || '') || ('LOCAL-' + Math.floor(100000 + Math.random() * 900000));

        let pasajeroId = null;
        if (telefono) {
            const pResp = await axios.get(
                `${SUPABASE_BASE}/rest/v1/pasajeros?whatsapp_id=eq.${encodeURIComponent(telLimpio)}&select=id`,
                { headers: supaHeaders() }
            );
            pasajeroId = pResp.data?.[0]?.id;
        }
        if (!pasajeroId) {
            const insPas = await axios.post(
                `${SUPABASE_BASE}/rest/v1/pasajeros`,
                { nombre: nombre.trim(), telefono: telLimpio, whatsapp_id: telefono ? telLimpio : null },
                { headers: supaHeaders({ 'Prefer': 'return=representation' }) }
            );
            pasajeroId = insPas.data[0].id;
        } else {
            await axios.patch(
                `${SUPABASE_BASE}/rest/v1/pasajeros?id=eq.${pasajeroId}`,
                { nombre: nombre.trim() },
                { headers: supaHeaders() }
            );
        }

        const codigoBase = 'MOVEXA-' + Math.floor(100000 + Math.random() * 900000);
        const stopChoice = Number(paradaId) || 1;
        const stopName = stopChoice === 2 ? 'Plaza Dorada' : 'Parque Puebla';
        const corridaInfo = CORRIDA_MAP[corrida] || { label: corrida };

        let realStopId = null;
        try {
            const pStop = await axios.get(
                `${SUPABASE_BASE}/rest/v1/paradas?nombre_parada=ilike.*${encodeURIComponent(stopName)}*&select=id`,
                { headers: supaHeaders() }
            );
            realStopId = pStop.data?.[0]?.id || null;
        } catch (_) {}

        // Insertar todos los asientos seleccionados
        for (let i = 0; i < seatList.length; i++) {
            const num = seatList[i];
            const codigoFila = i === 0 ? codigoBase : `${codigoBase}-${num}`;
            try {
                await axios.post(
                    `${SUPABASE_BASE}/rest/v1/reservaciones`,
                    {
                        codigo_reserva: codigoFila,
                        viaje_id: viaje.id,
                        pasajero_id: pasajeroId,
                        numero_asiento: num,
                        parada_descenso_id: realStopId,
                        codigo_qr_token: codigoBase,
                        estatus_pago: 'PENDIENTE',
                        estatus_abordaje: 'NO_ABORDADO'
                    },
                    { headers: supaHeaders({ 'Prefer': 'return=representation' }) }
                );
            } catch (dbErr) {
                const errData = dbErr.response?.data;
                console.error('❌ Error Supabase al insertar reservación:', errData || dbErr.message);
                if (errData?.code === '23505' && (errData?.details || errData?.message || '').includes('numero_asiento')) {
                    return res.status(409).json({ ok: false, error: `El asiento #${num} ya acaba de ser apartado. Elige otro.` });
                }
                return res.status(500).json({ ok: false, error: `Error de base de datos: ${errData?.message || dbErr.message}` });
            }
            seatHolds.delete(`${fechaViaje}_${corrida}_${num}`);
        }

        const qrDataUrl = await QRCode.toDataURL(codigoBase, { width: 240, margin: 2 });

        return res.json({
            ok: true,
            codigo: codigoBase,
            qrDataUrl,
            asientos: seatList,
            bajada: stopName,
            horario: corridaInfo.label,
            totalMXN: seatList.length * PRECIO_BOLETO
        });
    } catch (err) {
        console.error('❌ Error en POST /api/reservar:', err.response?.data || err.message);
        return res.status(500).json({ ok: false, error: 'Error al guardar la reservación en Supabase.' });
    }
});

// Recibir la imagen estética del boleto completo y enviarla a WhatsApp
app.post('/api/enviar-boleto-wa', async (req, res) => {
    try {
        const { codigo, telefono, imageBase64, caption } = req.body;
        if (!codigo || !imageBase64) return res.status(400).json({ ok: false });

        const cleanBase64 = imageBase64.replace(/^data:image\/\w+;base64,/, '');
        ticketImages.set(codigo, Buffer.from(cleanBase64, 'base64'));
        setTimeout(() => ticketImages.delete(codigo), 30 * 60 * 1000);

        if (telefono && WHATSAPP_TOKEN && PHONE_NUMBER_ID) {
            const telLimpio = formatMexicanPhone(telefono);
            const ticketImageUrl = `https://proyecto-movexa.onrender.com/api/boleto-img/${encodeURIComponent(codigo)}`;
            await sendImageMessage(telLimpio, ticketImageUrl, caption || `🎫 Tu boleto MOVEXA (${codigo})`);
        }
        return res.json({ ok: true });
    } catch (err) {
        console.error('❌ Error en POST /api/enviar-boleto-wa:', err.message);
        return res.status(500).json({ ok: false });
    }
});

app.get('/api/boleto-img/:codigo', (req, res) => {
    const buf = ticketImages.get(req.params.codigo);
    if (!buf) return res.status(404).send('Boleto expirado');
    res.setHeader('Content-Type', 'image/png');
    return res.send(buf);
});

app.get('/api/reservaciones', async (req, res) => {
    try {
        const fecha = req.query.fecha || getTodayMexico();
        const viajesResp = await axios.get(
            `${SUPABASE_BASE}/rest/v1/viajes_diarios?fecha=eq.${fecha}&select=id,unidad_id,corridas(origen,destino,hora_salida)`,
            { headers: supaHeaders() }
        );
        const viajes = viajesResp.data || [];
        if (viajes.length === 0) {
            return res.json({ ok: true, fecha, precioBoleto: PRECIO_BOLETO, reservaciones: [] });
        }

        const viajeMap = {};
        viajes.forEach(v => { viajeMap[v.id] = v; });
        const ids = viajes.map(v => v.id).join(',');

        const resResp = await axios.get(
            `${SUPABASE_BASE}/rest/v1/reservaciones?viaje_id=in.(${ids})&select=id,codigo_reserva,viaje_id,numero_asiento,estatus_pago,estatus_abordaje,fecha_creacion,pasajeros(nombre,telefono),paradas(nombre_parada)&order=fecha_creacion.desc`,
            { headers: supaHeaders() }
        );

        const lista = (resResp.data || []).map(r => {
            const v = viajeMap[r.viaje_id] || {};
            const c = v.corridas || {};
            const horaRaw = c.hora_salida || '00:00:00';
            const [hh, mm] = horaRaw.split(':');
            const hNum = parseInt(hh, 10);
            const ampm = hNum >= 12 ? 'PM' : 'AM';
            const h12 = String(hNum % 12 || 12).padStart(2, '0');
            const corridaLabel = `${h12}:${mm} ${ampm} (${c.origen || ''} ➔ ${c.destino || ''})`;

            return {
                id: r.id,
                codigo: r.codigo_reserva,
                pasajero: r.pasajeros?.nombre || 'Pasajero',
                telefono: r.pasajeros?.telefono || '',
                corrida: corridaLabel,
                horaSalida: horaRaw,
                origen: c.origen,
                destino: c.destino,
                unidadId: v.unidad_id || 1,
                asientoNum: r.numero_asiento,
                asiento: `#${r.numero_asiento}`,
                bajada: r.paradas?.nombre_parada || 'Parque Puebla',
                pago: r.estatus_pago || 'PENDIENTE',
                abordaje: r.estatus_abordaje === 'ABORDADO' ? 'ABORDADO' : 'PENDIENTE'
            };
        });

        return res.json({ ok: true, fecha, precioBoleto: PRECIO_BOLETO, reservaciones: lista });
    } catch (err) {
        console.error('❌ Error en GET /api/reservaciones:', err.response?.data || err.message);
        return res.status(500).json({ ok: false, error: 'Error consultando reservaciones.' });
    }
});

// Marcar abordaje de todos los asientos ligados al código del boleto
app.post('/api/abordar', async (req, res) => {
    try {
        const { codigo } = req.body;
        if (!codigo) return res.status(400).json({ ok: false, error: 'Código requerido' });

        const baseCode = codigo.split('-').slice(0, 2).join('-');
        const resp = await axios.patch(
            `${SUPABASE_BASE}/rest/v1/reservaciones?codigo_reserva=like.${encodeURIComponent(baseCode)}*`,
            { estatus_abordaje: 'ABORDADO', estatus_pago: 'PAGADO' },
            { headers: supaHeaders({ 'Prefer': 'return=representation' }) }
        );

        if (!resp.data || resp.data.length === 0) {
            return res.status(404).json({ ok: false, error: `No se encontró el boleto ${codigo}` });
        }
        return res.json({ ok: true, reservaciones: resp.data });
    } catch (err) {
        console.error('❌ Error en POST /api/abordar:', err.response?.data || err.message);
        return res.status(500).json({ ok: false, error: 'Error al registrar abordaje.' });
    }
});

app.post('/api/exportar-sheets', async (req, res) => {
    try {
        if (!SHEETS_WEBHOOK_URL) {
            return res.status(400).json({ ok: false, error: 'Falta configurar SHEETS_WEBHOOK_URL en Render.' });
        }
        const fecha = req.body?.fecha || getTodayMexico();
        const reservaciones = Array.isArray(req.body?.reservaciones) ? req.body.reservaciones : [];
        const precio = Number(req.body?.precioBoleto) || PRECIO_BOLETO;

        const resp = await axios.post(
            SHEETS_WEBHOOK_URL,
            { fecha, precioBoleto: precio, reservaciones },
            { headers: { 'Content-Type': 'application/json' }, timeout: 15000 }
        );

        return res.json({
            ok: true,
            sheetUrl: resp.data?.sheetUrl || null,
            message: 'Corte enviado a Google Sheets.'
        });
    } catch (err) {
        console.error('❌ Error en POST /api/exportar-sheets:', err.response?.data || err.message);
        return res.status(500).json({ ok: false, error: 'No se pudo enviar el corte a Google Sheets.' });
    }
});

app.post('/api/auth/verify', (req, res) => {
    const role = String(req.body?.role || '').trim().toLowerCase();
    const pin = String(req.body?.pin || '').trim();
    if (!pin) {
        return res.status(400).json({ ok: false, error: 'Ingresa un PIN.' });
    }
    const expected = role === 'owner' ? OWNER_PIN : role === 'driver' ? DRIVER_PIN : role === 'reset' ? RESET_PIN : null;
    if (!expected) {
        return res.status(400).json({ ok: false, error: 'Rol inválido.' });
    }
    if (pin !== expected) {
        return res.status(401).json({ ok: false, error: 'PIN incorrecto.' });
    }
    return res.json({ ok: true });
});

app.delete('/api/reservaciones', async (req, res) => {
    try {
        const providedPin = String(req.headers['x-reset-pin'] || req.query.pin || req.body?.pin || '').trim();
        if (providedPin !== RESET_PIN) {
            return res.status(403).json({ ok: false, error: 'Clave maestra incorrecta para reiniciar el día.' });
        }
        const fecha = req.query.fecha || getTodayMexico();
        const viajesResp = await axios.get(
            `${SUPABASE_BASE}/rest/v1/viajes_diarios?fecha=eq.${fecha}&select=id`,
            { headers: supaHeaders() }
        );
        const viajes = viajesResp.data || [];
        if (viajes.length > 0) {
            const ids = viajes.map(v => v.id).join(',');
            await axios.delete(
                `${SUPABASE_BASE}/rest/v1/reservaciones?viaje_id=in.(${ids})`,
                { headers: supaHeaders() }
            );
        }
        return res.json({ ok: true, message: 'Reservaciones del día eliminadas.' });
    } catch (err) {
        console.error('❌ Error en DELETE /api/reservaciones:', err.response?.data || err.message);
        return res.status(500).json({ ok: false, error: 'No se pudieron limpiar las reservaciones.' });
    }
});

app.get('/api/qr/:codigo', async (req, res) => {
    try {
        const codigo = req.params.codigo;
        const pngBuffer = await QRCode.toBuffer(codigo, { width: 360, margin: 2 });
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'public, max-age=86400');
        return res.send(pngBuffer);
    } catch (err) {
        return res.status(500).send('Error generando QR');
    }
});

// =============================================================================
// WEBHOOK DE WHATSAPP CLOUD API
// =============================================================================

app.get('/webhook', (req, res) => {
    const mode = req.query['hub.mode'];
    const token = req.query['hub.verify_token'];
    const challenge = req.query['hub.challenge'];

    if (mode && token && mode === 'subscribe' && token === VERIFY_TOKEN) {
        console.log('✅ Webhook verificado exitosamente con Meta.');
        return res.status(200).send(challenge);
    }
    return res.sendStatus(403);
});

app.post('/webhook', async (req, res) => {
    try {
        const body = req.body;
        if (body.object === 'whatsapp_business_account') {
            const entry = body.entry?.[0];
            const changes = entry?.changes?.[0];
            const value = changes?.value;
            const message = value?.messages?.[0];

            if (message) {
                const rawFrom = message.from;
                const from = formatMexicanPhone(rawFrom);
                const messageType = message.type;

                console.log(`📩 Mensaje recibido de ${from} (${rawFrom}) tipo [${messageType}]`);

                if (messageType === 'text') {
                    const text = message.text.body.trim().toLowerCase();
                    if (text.includes('pago') || text.includes('cuenta') || text.includes('oxxo')) {
                        await sendTextMessage(from, DATOS_PAGO);
                    } else if (text.includes('precio') || text.includes('costo')) {
                        await sendTextMessage(from, `🎫 *Tarifa Oficial MOVEXA*\nEl pasaje individual es de *${TARIFA_BOLETO}*.`);
                    } else {
                        await sendMainMenu(from);
                    }
                } else if (messageType === 'interactive') {
                    const buttonId = message.interactive?.button_reply?.id;
                    if (buttonId === 'BTN_TEZ_PUE') {
                        await sendSeatLinkButton(
                            from,
                            '🚐 Reserva Teziutlán ➔ Puebla',
                            `Costo oficial: *${TARIFA_BOLETO}*\n\nToca el botón de abajo para elegir fecha, horario y asientos.`,
                            `https://proyecto-movexa.onrender.com/webview_asientos.html?origen=Teziutlan&phone=${from}`
                        );
                    } else if (buttonId === 'BTN_PUE_TEZ') {
                        await sendSeatLinkButton(
                            from,
                            '🚐 Reserva Puebla ➔ Teziutlán',
                            `Costo oficial: *${TARIFA_BOLETO}*\n\nToca el botón de abajo para elegir fecha, horario y asientos.`,
                            `https://proyecto-movexa.onrender.com/webview_asientos.html?origen=Puebla&phone=${from}`
                        );
                    } else if (buttonId === 'BTN_PAGOS') {
                        await sendTextMessage(from, DATOS_PAGO);
                    }
                }
            }
            return res.status(200).send('EVENT_RECEIVED');
        }
        return res.sendStatus(404);
    } catch (error) {
        console.error('❌ Error procesando Webhook POST:', error.message);
        return res.status(500).send('ERROR');
    }
});

async function sendImageMessage(to, imageUrl, caption) {
    try {
        console.log(`📤 Enviando imagen de boleto a Meta API para ${to}...`);
        const resp = await axios.post(
            `https://graph.facebook.com/v18.0/${PHONE_NUMBER_ID}/messages`,
            {
                messaging_product: 'whatsapp',
                to: to,
                type: 'image',
                image: { link: imageUrl, caption: caption }
            },
            { headers: { 'Authorization': `Bearer ${WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' } }
        );
        console.log(`✅ Boleto enviado a ${to} exitosamente:`, resp.data);
    } catch (err) {
        console.error('❌ ERROR DETALLADO DESDE META GRAPH API (sendImageMessage):', err.response?.data || err.message);
    }
}

async function sendTextMessage(to, textBody) {
    try {
        const resp = await axios.post(
            `https://graph.facebook.com/v18.0/${PHONE_NUMBER_ID}/messages`,
            { messaging_product: 'whatsapp', to: to, type: 'text', text: { body: textBody } },
            { headers: { 'Authorization': `Bearer ${WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' } }
        );
        console.log(`✅ Respuesta enviada a ${to}:`, resp.data);
    } catch (err) {
        console.error('❌ ERROR DETALLADO DESDE META GRAPH API:', err.response?.data || err.message);
    }
}

async function sendSeatLinkButton(to, headerText, bodyText, url) {
    try {
        const resp = await axios.post(
            `https://graph.facebook.com/v18.0/${PHONE_NUMBER_ID}/messages`,
            {
                messaging_product: 'whatsapp',
                recipient_type: 'individual',
                to: to,
                type: 'interactive',
                interactive: {
                    type: 'cta_url',
                    header: { type: 'text', text: headerText },
                    body: { text: bodyText },
                    footer: { text: 'MOVEXA Transporte Express' },
                    action: {
                        name: 'cta_url',
                        parameters: { display_text: 'Elegir mis asientos', url: url }
                    }
                }
            },
            { headers: { 'Authorization': `Bearer ${WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' } }
        );
        console.log(`✅ Botón CTA URL enviado a ${to}:`, resp.data);
    } catch (err) {
        console.error('❌ ERROR DETALLADO DESDE META GRAPH API (sendSeatLinkButton):', err.response?.data || err.message);
    }
}

async function sendMainMenu(to) {
    try {
        const resp = await axios.post(
            `https://graph.facebook.com/v18.0/${PHONE_NUMBER_ID}/messages`,
            {
                messaging_product: 'whatsapp',
                to: to,
                type: 'interactive',
                interactive: {
                    type: 'button',
                    header: { type: 'text', text: '🚐 MOVEXA - Transporte & Paquetería' },
                    body: { text: '¡Hola! Bienvenido al servicio de reservaciones de MOVEXA Teziutlán ↔ Puebla.\n\n¿En qué ruta deseas reservar hoy?' },
                    footer: { text: 'Selecciona una opción para continuar' },
                    action: {
                        buttons: [
                            { type: 'reply', reply: { id: 'BTN_TEZ_PUE', title: 'Teziutlán ➔ Puebla' } },
                            { type: 'reply', reply: { id: 'BTN_PUE_TEZ', title: 'Puebla ➔ Teziutlán' } },
                            { type: 'reply', reply: { id: 'BTN_PAGOS', title: 'Datos de Pago / OXXO' } }
                        ]
                    }
                }
            },
            { headers: { 'Authorization': `Bearer ${WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' } }
        );
        console.log(`✅ Menú interactivo enviado a ${to}:`, resp.data);
    } catch (err) {
        console.error('❌ ERROR DETALLADO DESDE META GRAPH API (sendMainMenu):', err.response?.data || err.message);
    }
}

// Recordatorio único automático 30 minutos antes de cada salida
const sentReminders = new Set();

async function sendReminderTemplate(to, templateName, params) {
    try {
        const resp = await axios.post(
            `https://graph.facebook.com/v18.0/${PHONE_NUMBER_ID}/messages`,
            {
                messaging_product: 'whatsapp',
                to,
                type: 'template',
                template: {
                    name: templateName,
                    language: { code: 'es_MX' },
                    components: [{
                        type: 'body',
                        parameters: params.map(val => ({ type: 'text', text: String(val) }))
                    }]
                }
            },
            { headers: { 'Authorization': `Bearer ${WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' } }
        );
        console.log(`✅ Recordatorio (plantilla) enviado a ${to}:`, resp.data);
    } catch (err) {
        console.error('❌ Error enviando plantilla de recordatorio:', err.response?.data || err.message);
    }
}

async function checkAndSendTripReminders() {
    if (!WHATSAPP_TOKEN || !PHONE_NUMBER_ID) return;
    try {
        const nowMxStr = new Date().toLocaleString('en-US', { timeZone: 'America/Mexico_City' });
        const nowMx = new Date(nowMxStr);
        const today = getTodayMexico();

        const resp = await axios.get(
            `${SUPABASE_BASE}/rest/v1/viajes_diarios?fecha=eq.${today}&select=id,unidad_id,corridas(origen,destino,hora_salida)`,
            { headers: supaHeaders() }
        );
        const viajes = resp.data || [];
        if (viajes.length === 0) return;

        for (const v of viajes) {
            const c = v.corridas;
            if (!c || !c.hora_salida) continue;
            const [hh, mm] = c.hora_salida.split(':').map(Number);
            const tripTime = new Date(nowMx);
            tripTime.setHours(hh, mm, 0, 0);

            const diffMin = (tripTime.getTime() - nowMx.getTime()) / 60000;
            // Se dispara una sola vez exactamente ~30 minutos antes de la salida
            if (diffMin >= 29 && diffMin <= 31) {
                const resResp = await axios.get(
                    `${SUPABASE_BASE}/rest/v1/reservaciones?viaje_id=eq.${v.id}&estatus_abordaje=eq.NO_ABORDADO&select=codigo_reserva,numero_asiento,fecha_creacion,pasajeros(nombre,whatsapp_id,telefono)`,
                    { headers: supaHeaders() }
                );
                const rows = resResp.data || [];
                const grouped = new Map();
                for (const r of rows) {
                    const base = String(r.codigo_reserva || '').split('-').slice(0, 2).join('-');
                    const tel = formatMexicanPhone(r.pasajeros?.whatsapp_id || r.pasajeros?.telefono || '');
                    if (!tel || tel.startsWith('LOCAL')) continue;
                    if (!grouped.has(base)) {
                        grouped.set(base, {
                            base,
                            tel,
                            nombre: r.pasajeros?.nombre || 'Pasajero',
                            fechaCreacion: r.fecha_creacion || null,
                            asientos: []
                        });
                    }
                    grouped.get(base).asientos.push(`#${r.numero_asiento}`);
                }

                for (const g of grouped.values()) {
                    const key = `${today}_${g.base}`;
                    if (sentReminders.has(key)) continue;
                    sentReminders.add(key);

                    const h12 = `${String(hh % 12 || 12).padStart(2, '0')}:${String(mm).padStart(2, '0')} ${hh >= 12 ? 'pm' : 'am'}`;
                    const ruta = `${c.origen} ➔ ${c.destino}`;
                    const asientosTxt = g.asientos.join(', ');

                    const hoursSinceBooking = g.fechaCreacion
                        ? (Date.now() - new Date(g.fechaCreacion).getTime()) / (1000 * 60 * 60)
                        : 999;

                    if (hoursSinceBooking >= 23 && REMINDER_TEMPLATE_NAME) {
                        await sendReminderTemplate(g.tel, REMINDER_TEMPLATE_NAME, [
                            g.nombre,
                            h12,
                            ruta,
                            asientosTxt,
                            g.base
                        ]);
                    } else {
                        const msg = `⏰ *Recordatorio de Viaje - MOVEXA*\n\nHola *${g.nombre}*, te recordamos que tu viaje sale hoy en *30 minutos* (${h12}).\n\n• *Ruta:* ${ruta}\n• *Asientos:* ${asientosTxt}\n• *Código:* ${g.base}\n\nPor favor preséntate con anticipación. ¡Buen viaje! 🚐`;
                        await sendTextMessage(g.tel, msg);
                    }
                }
            }
        }
    } catch (err) {
        console.error('⚠️ Error en recordatorios:', err.message);
    }
}

setInterval(checkAndSendTripReminders, 60 * 1000);

app.listen(PORT, () => {
    console.log(`🚀 Servidor Webhook de MOVEXA listo en puerto ${PORT}`);
});