/**
 * SERVIDOR WEBHOOK WHATSAPP CLOUD API, BLOQUEO TEMPORAL, SUPABASE & BOLETOS
 * Empresa: MOVEXA (Teziutlán ↔ Puebla)
 * Archivo: server.js
 */

require('dotenv').config();
const express = require('express');
const axios = require('axios');
const QRCode = require('qrcode');
let sharp = null;
try {
    sharp = require('sharp');
} catch (_) {
    console.warn('⚠️ sharp no está instalado: /api/boleto-oficial usará respaldo QR simple.');
}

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
const REMINDER_TEMPLATE_NAME = String(process.env.WHATSAPP_REMINDER_TEMPLATE || '').trim();
const CLARA_WHATSAPP = formatMexicanPhone(process.env.CLARA_WHATSAPP || '522311804697');
const MARIANA_WHATSAPP = formatMexicanPhone(process.env.MARIANA_WHATSAPP || '');
const BOT_WHATSAPP_NUMBER = formatMexicanPhone(process.env.BOT_WHATSAPP_NUMBER || '');

const MAX_CASH_SEATS = 2;
const TRANSFER_HOLD_MINUTES = 20;
const MAX_TOTAL_CAPACITY = 16; // Tope incluyendo boletos extra/pasillo
const receiptsSubmitted = new Set();

// Candado en memoria para evitar doble aprobación/rechazo de un mismo comprobante
const transferActionsLog = new Map();

function getReviewerList() {
    const list = [];
    if (CLARA_WHATSAPP) list.push({ nombre: 'Clara', tel: CLARA_WHATSAPP });
    if (MARIANA_WHATSAPP && MARIANA_WHATSAPP !== CLARA_WHATSAPP) {
        list.push({ nombre: 'Mariana', tel: MARIANA_WHATSAPP });
    }
    return list;
}

function getReviewerByPhone(phone) {
    const clean = formatMexicanPhone(phone || '');
    return getReviewerList().find(r => r.tel === clean) || null;
}

const SUPABASE_BASE = (process.env.SUPABASE_URL || 'https://shjhxmnfhvzftiuktprw.supabase.co')
    .replace(/\/rest\/v1\/?$/, '')
    .replace(/\/$/, '');
const SUPABASE_KEY = process.env.SUPABASE_KEY;

const PRECIO_BOLETO = 200.00;
const TARIFA_BOLETO = "$200.00 MXN";
const HOLD_DURATION_MS = 3 * 60 * 1000; // 3 minutos de apartado temporal

const DATOS_PAGO = `
💳 *Datos para Transferencia Bancaria*
───────────────────────
🏦 *Banco:* BBVA Bancomer
💳 *Cuenta:* 152 484 8222
🔢 *CLABE:* 0126 7201 5248 482228
👤 *Titular:* Clara Ibeth García Ramos

📝 *Tip rápido:* Anota tu código *MOVEXA* en el concepto y envíanos tu comprobante para activar tu pase QR al momento. ✨`;

const CORRIDA_MAP = {
    'TEZ-PUE-0500': { origen: 'Teziutlán', destino: 'Puebla', hora: '05:00:00', unidadId: 2, label: '05:00 AM (Teziutlán ➔ Puebla)' },
    'TEZ-PUE-0600': { origen: 'Teziutlán', destino: 'Puebla', hora: '06:00:00', unidadId: 1, label: '06:00 AM (Teziutlán ➔ Puebla)' },
    'TEZ-PUE-0800': { origen: 'Teziutlán', destino: 'Puebla', hora: '08:00:00', unidadId: 1, label: '08:00 AM (Teziutlán ➔ Puebla)' },
    'TEZ-PUE-1100': { origen: 'Teziutlán', destino: 'Puebla', hora: '11:00:00', unidadId: 2, label: '11:00 AM (Teziutlán ➔ Puebla)' },
    'TEZ-PUE-1200': { origen: 'Teziutlán', destino: 'Puebla', hora: '12:00:00', unidadId: 1, label: '12:00 PM (Teziutlán ➔ Puebla)' },
    'TEZ-PUE-1400': { origen: 'Teziutlán', destino: 'Puebla', hora: '14:00:00', unidadId: 2, label: '02:00 PM (Teziutlán ➔ Puebla)' },
    'TEZ-PUE-1600': { origen: 'Teziutlán', destino: 'Puebla', hora: '16:00:00', unidadId: 1, label: '04:00 PM (Teziutlán ➔ Puebla)' },
    'TEZ-PUE-1700': { origen: 'Teziutlán', destino: 'Puebla', hora: '17:00:00', unidadId: 2, label: '05:00 PM (Teziutlán ➔ Puebla)' },
    'TEZ-PUE-2000': { origen: 'Teziutlán', destino: 'Puebla', hora: '20:00:00', unidadId: 1, label: '08:00 PM (Teziutlán ➔ Puebla)' },
    'PUE-TEZ-0500': { origen: 'Puebla', destino: 'Teziutlán', hora: '05:00:00', unidadId: 1, label: '05:00 AM (Puebla ➔ Teziutlán)' },
    'PUE-TEZ-0800': { origen: 'Puebla', destino: 'Teziutlán', hora: '08:00:00', unidadId: 2, label: '08:00 AM (Puebla ➔ Teziutlán)' },
    'PUE-TEZ-0900': { origen: 'Puebla', destino: 'Teziutlán', hora: '09:00:00', unidadId: 1, label: '09:00 AM (Puebla ➔ Teziutlán)' },
    'PUE-TEZ-1000': { origen: 'Puebla', destino: 'Teziutlán', hora: '10:00:00', unidadId: 1, label: '10:00 AM (Puebla ➔ Teziutlán)' },
    'PUE-TEZ-1100': { origen: 'Puebla', destino: 'Teziutlán', hora: '11:00:00', unidadId: 1, label: '11:00 AM (Puebla ➔ Teziutlán)' },
    'PUE-TEZ-1300': { origen: 'Puebla', destino: 'Teziutlán', hora: '13:00:00', unidadId: 2, label: '01:00 PM (Puebla ➔ Teziutlán)' },
    'PUE-TEZ-1400': { origen: 'Puebla', destino: 'Teziutlán', hora: '14:00:00', unidadId: 2, label: '02:00 PM (Puebla ➔ Teziutlán)' },
    'PUE-TEZ-1500': { origen: 'Puebla', destino: 'Teziutlán', hora: '15:00:00', unidadId: 1, label: '03:00 PM (Puebla ➔ Teziutlán)' },
    'PUE-TEZ-1700': { origen: 'Puebla', destino: 'Teziutlán', hora: '17:00:00', unidadId: 1, label: '05:00 PM (Puebla ➔ Teziutlán)' },
    'PUE-TEZ-1900': { origen: 'Puebla', destino: 'Teziutlán', hora: '19:00:00', unidadId: 2, label: '07:00 PM (Puebla ➔ Teziutlán)' },
    'PUE-TEZ-2000': { origen: 'Puebla', destino: 'Teziutlán', hora: '20:00:00', unidadId: 2, label: '08:00 PM (Puebla ➔ Teziutlán)' }
};

// Bloqueos temporales en memoria: key = `${fecha}_${corrida}_${asiento}` -> { sessionId, expiresAt }
const seatHolds = new Map();
// Cache temporal de imágenes completas del boleto para enviarlas por WhatsApp
const ticketImages = new Map();
// Historial de faltas ("plantones") en memoria por teléfono
const noShowCounts = new Map();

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
    if (!phone) return '';
    let clean = phone.toString().replace(/[^0-9]/g, '');
    if (clean.startsWith('521') && clean.length === 13) {
        clean = '52' + clean.substring(3);
    } else if (clean.length === 10) {
        clean = '52' + clean;
    }
    return clean;
}

function formatHora12(horaRaw) {
    const [hh, mm] = String(horaRaw || '00:00:00').split(':').map(Number);
    const ampm = hh >= 12 ? 'PM' : 'AM';
    const h12 = String(hh % 12 || 12).padStart(2, '0');
    return `${h12}:${String(mm || 0).padStart(2, '0')} ${ampm}`;
}

function supaHeaders(extra = {}) {
    return {
        'apikey': SUPABASE_KEY,
        'Authorization': `Bearer ${SUPABASE_KEY}`,
        'Content-Type': 'application/json',
        ...extra
    };
}

function resolveStopName(corridaInfo, paradaId) {
    const stopChoice = Number(paradaId) || 1;
    if (corridaInfo?.destino === 'Teziutlán') {
        return stopChoice === 2 ? 'Plaza Dorada' : 'Terminal Teziutlán';
    }
    return stopChoice === 2 ? 'Plaza Dorada' : 'Parque Puebla';
}

async function resolveStopId(stopName) {
    try {
        const pStop = await axios.get(
            `${SUPABASE_BASE}/rest/v1/paradas?nombre_parada=ilike.*${encodeURIComponent(stopName)}*&select=id`,
            { headers: supaHeaders() }
        );
        return pStop.data?.[0]?.id || null;
    } catch (_) {
        return null;
    }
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
        `${SUPABASE_BASE}/rest/v1/viajes_diarios?corrida_id=eq.${corridaId}&fecha=eq.${fecha}&select=id,unidad_id,estatus`,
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

// Buscar reservaciones activas (no abordadas) de un pasajero por teléfono
async function findActiveReservationsByPhone(phone) {
    const tel = formatMexicanPhone(phone);
    if (!tel) return [];

    const pResp = await axios.get(
        `${SUPABASE_BASE}/rest/v1/pasajeros?or=(whatsapp_id.eq.${encodeURIComponent(tel)},telefono.eq.${encodeURIComponent(tel)})&select=id,nombre`,
        { headers: supaHeaders() }
    );
    const pasajeros = pResp.data || [];
    if (pasajeros.length === 0) return [];

    const pasajeroIds = pasajeros.map(p => p.id).join(',');
    const nombreMap = new Map(pasajeros.map(p => [p.id, p.nombre]));

    const rResp = await axios.get(
        `${SUPABASE_BASE}/rest/v1/reservaciones?pasajero_id=in.(${pasajeroIds})&estatus_abordaje=eq.NO_ABORDADO&select=id,codigo_reserva,pasajero_id,numero_asiento,estatus_pago,fecha_creacion,viajes_diarios(id,fecha,estatus,corridas(origen,destino,hora_salida)),paradas(nombre_parada)&order=fecha_creacion.desc`,
        { headers: supaHeaders() }
    );

    const today = getTodayMexico();
    const grouped = new Map();

    for (const r of (rResp.data || [])) {
        const v = r.viajes_diarios || {};
        if (!v.fecha || v.fecha < today || v.estatus === 'CANCELADO') continue;

        const baseCode = String(r.codigo_reserva || '').split('-').slice(0, 2).join('-');
        if (!baseCode) continue;

        if (!grouped.has(baseCode)) {
            const c = v.corridas || {};
            grouped.set(baseCode, {
                codigo: baseCode,
                tel,
                nombre: nombreMap.get(r.pasajero_id) || 'Pasajero',
                fecha: v.fecha,
                horaRaw: c.hora_salida || '00:00:00',
                hora12: formatHora12(c.hora_salida),
                origen: c.origen || 'Teziutlán',
                destino: c.destino || 'Puebla',
                ruta: `${c.origen || 'Teziutlán'} ➔ ${c.destino || 'Puebla'}`,
                bajada: r.paradas?.nombre_parada || 'Terminal',
                estatusPago: r.estatus_pago || 'PENDIENTE',
                fechaCreacion: r.fecha_creacion || null,
                asientos: []
            });
        }
        grouped.get(baseCode).asientos.push(Number(r.numero_asiento));
    }

    return [...grouped.values()]
        .map(g => ({
            ...g,
            asientos: [...new Set(g.asientos)].sort((a, b) => a - b),
            asientosTxt: [...new Set(g.asientos)].sort((a, b) => a - b).map(n => `#${n}`).join(', '),
            totalMXN: [...new Set(g.asientos)].length * PRECIO_BOLETO
        }))
        .sort((a, b) => `${a.fecha} ${a.horaRaw}`.localeCompare(`${b.fecha} ${b.horaRaw}`));
}

async function getReservationDetailsByCode(baseCode) {
    const cleanCode = String(baseCode || '').split('-').slice(0, 2).join('-');
    if (!cleanCode) return null;

    const qResp = await axios.get(
        `${SUPABASE_BASE}/rest/v1/reservaciones?codigo_reserva=like.${encodeURIComponent(cleanCode)}*&estatus_abordaje=eq.NO_ABORDADO&select=id,codigo_reserva,numero_asiento,estatus_pago,fecha_creacion,viajes_diarios(fecha,corridas(origen,destino,hora_salida)),pasajeros(nombre,whatsapp_id,telefono),paradas(nombre_parada)`,
        { headers: supaHeaders() }
    );
    const rows = qResp.data || [];
    if (rows.length === 0) return null;

    const first = rows[0];
    const v = first.viajes_diarios || {};
    const c = v.corridas || {};
    const asientos = [...new Set(rows.map(r => Number(r.numero_asiento)))].sort((a, b) => a - b);

    return {
        codigo: cleanCode,
        nombre: first.pasajeros?.nombre || 'Pasajero',
        tel: formatMexicanPhone(first.pasajeros?.whatsapp_id || first.pasajeros?.telefono || ''),
        fecha: v.fecha || '',
        horaRaw: c.hora_salida || '00:00:00',
        hora12: formatHora12(c.hora_salida),
        origen: c.origen || 'Teziutlán',
        destino: c.destino || 'Puebla',
        ruta: `${c.origen || 'Teziutlán'} ➔ ${c.destino || 'Puebla'}`,
        bajada: first.paradas?.nombre_parada || '',
        estatusPago: first.estatus_pago || 'PENDIENTE',
        asientos,
        asientosTxt: asientos.map(n => n >= 100 ? `E${n - 100}` : `#${n}`).join(', '),
        tienePendienteEfectivo: rows.some(r => (r.estatus_pago || 'PENDIENTE') === 'PENDIENTE'),
        fechaCreacion: first.fecha_creacion || null
    };
}

// =============================================================================
// ENDPOINTS API: CONFIG, DISPONIBILIDAD, BLOQUEO TEMPORAL, RESERVA Y BOLETOS
// =============================================================================

app.get('/api/config-publico', (req, res) => {
    res.json({
        ok: true,
        claraWhatsapp: CLARA_WHATSAPP || '',
        precioBoleto: PRECIO_BOLETO
    });
});

app.get('/api/asientos', async (req, res) => {
    try {
        cleanExpiredHolds();
        const scheduleCode = req.query.corrida || 'TEZ-PUE-0500';
        const fecha = req.query.fecha || getTodayMexico();
        const sessionId = req.query.sessionId || '';
        const viaje = await getOrCreateViaje(scheduleCode, fecha);

        const rResp = await axios.get(
            `${SUPABASE_BASE}/rest/v1/reservaciones?viaje_id=eq.${viaje.id}&select=numero_asiento,estatus_pago,estatus_abordaje`,
            { headers: supaHeaders() }
        );
        const activosViaje = (rResp.data || [])
            .filter(r => r.estatus_abordaje !== 'CANCELADO' && r.estatus_abordaje !== 'NO_LLEGO');
        const ocupados = activosViaje
            .filter(r => Number(r.numero_asiento) < 100)
            .map(r => r.numero_asiento);
        const extrasCount = activosViaje.filter(r => Number(r.numero_asiento) >= 100).length;
        const totalOcupados = ocupados.length + extrasCount;

        // Asientos apartados temporalmente por OTROS usuarios
        const prefix = `${fecha}_${scheduleCode}_`;
        const retenidos = [];
        for (const [key, val] of seatHolds.entries()) {
            if (key.startsWith(prefix) && val.sessionId !== sessionId) {
                const seatNum = Number(key.replace(prefix, ''));
                if (!ocupados.includes(seatNum)) retenidos.push(seatNum);
            }
        }

        return res.json({ ok: true, viajeId: viaje.id, cancelado: viaje.estatus === 'CANCELADO', ocupados, retenidos, extrasCount, totalOcupados, maxCapacity: MAX_TOTAL_CAPACITY });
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

// Guardar 1 o varios asientos en Supabase (Efectivo o Transferencia)
app.post('/api/reservar', async (req, res) => {
    try {
        cleanExpiredHolds();
        const { nombre, telefono, corrida, asiento, asientos, paradaId, fecha, sessionId, metodoPago } = req.body;
        const seatList = Array.isArray(asientos) && asientos.length > 0
            ? asientos.map(Number)
            : (asiento ? [Number(asiento)] : []);

        if (!nombre || !corrida || seatList.length === 0) {
            return res.status(400).json({ ok: false, error: 'Faltan datos obligatorios.' });
        }

        const formaPago = String(metodoPago || 'EFECTIVO').toUpperCase() === 'TRANSFERENCIA' ? 'TRANSFERENCIA' : 'EFECTIVO';
        const fechaViaje = fecha || getTodayMexico();
        const isOwnerBypass = String(req.headers['x-owner-pin'] || '').trim() === OWNER_PIN;

        if (formaPago === 'EFECTIVO' && !isOwnerBypass && seatList.length > MAX_CASH_SEATS) {
            return res.status(400).json({
                ok: false,
                error: `Para apartar ${MAX_CASH_SEATS + 1} o más asientos pedimos pago por Transferencia para garantizar tus lugares. Si solo tienes efectivo, acude a base o escríbenos por WhatsApp.`
            });
        }

        // Validar si el número tiene historial de plantones y pidió efectivo
        const telLimpio = formatMexicanPhone(telefono || '') || ('LOCAL-' + Math.floor(100000 + Math.random() * 900000));
        const faltasPrevias = noShowCounts.get(telLimpio) || 0;
        if (formaPago === 'EFECTIVO' && faltasPrevias >= 2) {
            return res.status(403).json({
                ok: false,
                error: 'Tu número tiene 2 o más inasistencias previas sin aviso. Para apartar nuevos lugares elige pago por Transferencia.'
            });
        }

        // Validar que ningún asiento esté retenido por otra sesión
        for (const num of seatList) {
            const key = `${fechaViaje}_${corrida}_${num}`;
            const hold = seatHolds.get(key);
            if (hold && sessionId && hold.sessionId !== sessionId) {
                return res.status(409).json({ ok: false, error: `El asiento #${num} está apartado temporalmente por otro pasajero.` });
            }
        }

        const viaje = await getOrCreateViaje(corrida, fechaViaje);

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

        // Candado por teléfono y corrida: evitar que burlen el tope apartando de 1 en 1 en efectivo
        if (formaPago === 'EFECTIVO' && !isOwnerBypass && pasajeroId) {
            const existResp = await axios.get(
                `${SUPABASE_BASE}/rest/v1/reservaciones?viaje_id=eq.${viaje.id}&pasajero_id=eq.${pasajeroId}&estatus_pago=eq.PENDIENTE&estatus_abordaje=eq.NO_ABORDADO&select=id`,
                { headers: supaHeaders() }
            );
            const yaPendientes = (existResp.data || []).length;
            if (yaPendientes + seatList.length > MAX_CASH_SEATS) {
                return res.status(400).json({
                    ok: false,
                    error: `Ya tienes ${yaPendientes} asiento(s) apartado(s) en efectivo en esta corrida. Para sumar más lugares elige pago por Transferencia.`
                });
            }
        }

        const codigoBase = 'MOVEXA-' + Math.floor(100000 + Math.random() * 900000);
        const corridaInfo = CORRIDA_MAP[corrida] || { label: corrida };
        const stopName = resolveStopName(corridaInfo, paradaId);
        const realStopId = await resolveStopId(stopName);
        const estatusPagoInicial = formaPago === 'TRANSFERENCIA' ? 'PENDIENTE_TRANSF' : 'PENDIENTE';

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
                        estatus_pago: estatusPagoInicial,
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

        const totalMXN = seatList.length * PRECIO_BOLETO;

        // Si eligió transferencia, NO enviamos el QR aún; mandamos instrucciones + botón para enviar comprobante
        if (formaPago === 'TRANSFERENCIA') {
            if (telefono && WHATSAPP_TOKEN && PHONE_NUMBER_ID && !telLimpio.startsWith('LOCAL')) {
                const seatsTxt = seatList.map(n => `#${n}`).join(', ');
                const msg = `¡Hola, *${nombre.trim()}*! 👋 Ya apartamos tus lugares temporalmente:\n\n🎟️ *Código (ponlo en el concepto):* ${codigoBase}\n🚐 *Ruta:* ${corridaInfo.label}\n📅 *Fecha:* ${fechaViaje}\n💺 *Asientos:* ${seatsTxt}\n💰 *Total:* $${totalMXN.toLocaleString('es-MX', { minimumFractionDigits: 2 })} MXN\n${DATOS_PAGO}\n\nEn cuanto validemos tu comprobante, te enviaremos tu *boleto QR oficial* por aquí. 🙌`;
                const msgConInstruccion = `${msg}\n\n⏰ *Tienes ${TRANSFER_HOLD_MINUTES} minutos* para enviar la foto o PDF de tu comprobante *aquí mismo en este chat*; si no llega a tiempo, los asientos se liberan automáticamente.`;
                await sendTextMessage(telLimpio, `⏳ *Apartado Pendiente de Pago - MOVEXA*\n\n${msgConInstruccion}`);
            }
            return res.json({
                ok: true,
                codigo: codigoBase,
                qrDataUrl: null,
                asientos: seatList,
                bajada: stopName,
                horario: corridaInfo.label,
                totalMXN,
                metodoPago: formaPago,
                claraWhatsapp: CLARA_WHATSAPP
            });
        }

        const qrDataUrl = await QRCode.toDataURL(codigoBase, { width: 240, margin: 2 });

        return res.json({
            ok: true,
            codigo: codigoBase,
            qrDataUrl,
            asientos: seatList,
            bajada: stopName,
            horario: corridaInfo.label,
            totalMXN,
            metodoPago: formaPago,
            claraWhatsapp: CLARA_WHATSAPP
        });
    } catch (err) {
        console.error('❌ Error en POST /api/reservar:', err.response?.data || err.message);
        return res.status(500).json({ ok: false, error: 'Error al guardar la reservación en Supabase.' });
    }
});

// Venta rápida desde App del Chofer (aborda y paga al instante)
app.post('/api/venta-rapida', async (req, res) => {
    try {
        cleanExpiredHolds();
        const { corrida, fecha, asientos, nombre, paradaId, metodoPago } = req.body;
        const seatList = Array.isArray(asientos) ? asientos.map(Number).filter(Boolean) : [];
        if (!corrida || seatList.length === 0) {
            return res.status(400).json({ ok: false, error: 'Selecciona corrida y al menos un asiento.' });
        }

        const fechaViaje = fecha || getTodayMexico();
        const formaPago = String(metodoPago || 'EFECTIVO').toUpperCase() === 'TRANSFERENCIA'
            ? 'PAGADO_TRANSF'
            : 'PAGADO_EFECTIVO';
        const nombrePasajero = (nombre || '').trim() || 'Pasajero Abordo';

        const viaje = await getOrCreateViaje(corrida, fechaViaje);
        const insPas = await axios.post(
            `${SUPABASE_BASE}/rest/v1/pasajeros`,
            { nombre: nombrePasajero, telefono: 'ABORDO-' + Math.floor(100000 + Math.random() * 900000), whatsapp_id: null },
            { headers: supaHeaders({ 'Prefer': 'return=representation' }) }
        );
        const pasajeroId = insPas.data[0].id;

        const codigoBase = 'MOVEXA-' + Math.floor(100000 + Math.random() * 900000);
        const corridaInfo = CORRIDA_MAP[corrida] || { label: corrida };
        const stopName = resolveStopName(corridaInfo, paradaId);
        const realStopId = await resolveStopId(stopName);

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
                        estatus_pago: formaPago,
                        estatus_abordaje: 'ABORDADO'
                    },
                    { headers: supaHeaders({ 'Prefer': 'return=representation' }) }
                );
            } catch (dbErr) {
                const errData = dbErr.response?.data;
                if (errData?.code === '23505') {
                    return res.status(409).json({ ok: false, error: `El asiento #${num} ya está ocupado.` });
                }
                return res.status(500).json({ ok: false, error: errData?.message || dbErr.message });
            }
            seatHolds.delete(`${fechaViaje}_${corrida}_${num}`);
        }

        return res.json({
            ok: true,
            codigo: codigoBase,
            asientos: seatList,
            metodoPago: formaPago,
            totalMXN: seatList.length * PRECIO_BOLETO
        });
    } catch (err) {
        console.error('❌ Error en POST /api/venta-rapida:', err.response?.data || err.message);
        return res.status(500).json({ ok: false, error: 'Error al registrar venta rápida.' });
    }
});

// Venta de boleto EXTRA / pasillo (solo desde App del Chofer, invisible en el mapa de clientes)
app.post('/api/venta-extra', async (req, res) => {
    try {
        const { corrida, fecha, cantidad, nombre, paradaId, metodoPago } = req.body;
        const qty = Math.max(1, Math.min(5, Number(cantidad) || 1));
        if (!corrida) {
            return res.status(400).json({ ok: false, error: 'Selecciona la corrida.' });
        }

        const fechaViaje = fecha || getTodayMexico();
        const formaPago = String(metodoPago || 'EFECTIVO').toUpperCase() === 'TRANSFERENCIA'
            ? 'PAGADO_TRANSF'
            : 'PAGADO_EFECTIVO';
        const nombrePasajero = (nombre || '').trim() || 'Pasajero Extra';

        const viaje = await getOrCreateViaje(corrida, fechaViaje);
        const occResp = await axios.get(
            `${SUPABASE_BASE}/rest/v1/reservaciones?viaje_id=eq.${viaje.id}&select=numero_asiento,estatus_abordaje`,
            { headers: supaHeaders() }
        );
        const activos = (occResp.data || []).filter(r => r.estatus_abordaje !== 'CANCELADO' && r.estatus_abordaje !== 'NO_LLEGO');
        if (activos.length + qty > MAX_TOTAL_CAPACITY) {
            const disponiblesExtra = Math.max(0, MAX_TOTAL_CAPACITY - activos.length);
            return res.status(409).json({
                ok: false,
                error: `La unidad tiene tope de ${MAX_TOTAL_CAPACITY} pasajeros en total (actualmente ${activos.length}). Solo caben ${disponiblesExtra} extra(s).`
            });
        }

        const usedExtras = new Set(activos.map(r => Number(r.numero_asiento)).filter(n => n >= 100));
        const assignedExtras = [];
        let candidate = 101;
        while (assignedExtras.length < qty && candidate <= 150) {
            if (!usedExtras.has(candidate)) {
                assignedExtras.push(candidate);
                usedExtras.add(candidate);
            }
            candidate++;
        }

        const insPas = await axios.post(
            `${SUPABASE_BASE}/rest/v1/pasajeros`,
            { nombre: nombrePasajero, telefono: 'EXTRA-' + Math.floor(100000 + Math.random() * 900000), whatsapp_id: null },
            { headers: supaHeaders({ 'Prefer': 'return=representation' }) }
        );
        const pasajeroId = insPas.data[0].id;

        const codigoBase = 'MOVEXA-' + Math.floor(100000 + Math.random() * 900000);
        const corridaInfo = CORRIDA_MAP[corrida] || { label: corrida };
        const stopName = resolveStopName(corridaInfo, paradaId);
        const realStopId = await resolveStopId(stopName);

        for (let i = 0; i < assignedExtras.length; i++) {
            const num = assignedExtras[i];
            const codigoFila = i === 0 ? codigoBase : `${codigoBase}-E${num - 100}`;
            await axios.post(
                `${SUPABASE_BASE}/rest/v1/reservaciones`,
                {
                    codigo_reserva: codigoFila,
                    viaje_id: viaje.id,
                    pasajero_id: pasajeroId,
                    numero_asiento: num,
                    parada_descenso_id: realStopId,
                    codigo_qr_token: codigoBase,
                    estatus_pago: formaPago,
                    estatus_abordaje: 'ABORDADO'
                },
                { headers: supaHeaders({ 'Prefer': 'return=representation' }) }
            );
        }

        const labels = assignedExtras.map(n => `E${n - 100}`);
        return res.json({
            ok: true,
            codigo: codigoBase,
            extras: labels,
            totalOcupados: activos.length + assignedExtras.length,
            maxCapacity: MAX_TOTAL_CAPACITY,
            metodoPago: formaPago,
            totalMXN: assignedExtras.length * PRECIO_BOLETO
        });
    } catch (err) {
        console.error('❌ Error en POST /api/venta-extra:', err.response?.data || err.message);
        return res.status(500).json({ ok: false, error: 'Error al registrar boleto extra.' });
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
            await sendImageMessage(
                telLimpio,
                ticketImageUrl,
                caption || `🎫 ¡Aquí tienes tu boleto oficial MOVEXA (${codigo})! Preséntalo al abordar. ¡Buen viaje! 🚐✨`
            );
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
            `${SUPABASE_BASE}/rest/v1/viajes_diarios?fecha=eq.${fecha}&select=id,unidad_id,estatus,corridas(origen,destino,hora_salida)`,
            { headers: supaHeaders() }
        );
        const viajes = viajesResp.data || [];
        if (viajes.length === 0) {
            return res.json({ ok: true, fecha, precioBoleto: PRECIO_BOLETO, reservaciones: [], canceladas: [] });
        }

        const viajeMap = {};
        viajes.forEach(v => { viajeMap[v.id] = v; });
        const ids = viajes.map(v => v.id).join(',');

        const resResp = await axios.get(
            `${SUPABASE_BASE}/rest/v1/reservaciones?viaje_id=in.(${ids})&select=id,codigo_reserva,viaje_id,numero_asiento,estatus_pago,estatus_abordaje,fecha_creacion,pasajeros(nombre,telefono),paradas(nombre_parada)&order=fecha_creacion.desc`,
            { headers: supaHeaders() }
        );

        const lista = (resResp.data || [])
            .filter(r => r.estatus_abordaje !== 'CANCELADO' && r.estatus_abordaje !== 'NO_LLEGO')
            .map(r => {
                const v = viajeMap[r.viaje_id] || {};
                const c = v.corridas || {};
                const horaRaw = c.hora_salida || '00:00:00';
                const corridaLabel = `${formatHora12(horaRaw)} (${c.origen || ''} ➔ ${c.destino || ''})`;
                const dbPago = r.estatus_pago || 'PENDIENTE';
                const rawPago = dbPago === 'PENDIENTE_TRANSF' ? 'PENDIENTE_TRANSFERENCIA' : (dbPago === 'PAGADO_TRANSF' ? 'PAGADO_TRANSFERENCIA' : dbPago);
                const metodoPago = rawPago.includes('TRANSFERENCIA') ? 'TRANSFERENCIA'
                    : rawPago.includes('EFECTIVO') ? 'EFECTIVO' : 'PENDIENTE';
                const telClean = formatMexicanPhone(r.pasajeros?.telefono || '');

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
                    asiento: Number(r.numero_asiento) >= 100 ? `E${Number(r.numero_asiento) - 100}` : `#${r.numero_asiento}`,
                    bajada: r.paradas?.nombre_parada || 'Parque Puebla',
                    pago: rawPago,
                    metodoPago,
                    abordaje: r.estatus_abordaje === 'ABORDADO' ? 'ABORDADO' : 'PENDIENTE',
                    noShows: telClean ? (noShowCounts.get(telClean) || 0) : 0
                };
            });

        const canceladas = viajes
            .filter(v => v.estatus === 'CANCELADO')
            .map(v => {
                const c = v.corridas || {};
                const entry = Object.entries(CORRIDA_MAP).find(([, info]) =>
                    info.origen === c.origen && info.destino === c.destino && info.hora === c.hora_salida
                );
                return {
                    corridaCode: entry ? entry[0] : null,
                    origen: c.origen,
                    destino: c.destino,
                    horaSalida: c.hora_salida,
                    unidadId: v.unidad_id || 1
                };
            })
            .filter(x => x.corridaCode);

        return res.json({ ok: true, fecha, precioBoleto: PRECIO_BOLETO, reservaciones: lista, canceladas });
    } catch (err) {
        console.error('❌ Error en GET /api/reservaciones:', err.response?.data || err.message);
        return res.status(500).json({ ok: false, error: 'Error consultando reservaciones.' });
    }
});

// Marcar abordaje de todos los asientos ligados al código del boleto (eligiendo Efectivo o Transferencia)
app.post('/api/abordar', async (req, res) => {
    try {
        const { codigo, metodoPago } = req.body;
        if (!codigo) return res.status(400).json({ ok: false, error: 'Código requerido' });

        const baseCode = codigo.split('-').slice(0, 2).join('-');
        const checkResp = await axios.get(
            `${SUPABASE_BASE}/rest/v1/reservaciones?codigo_reserva=like.${encodeURIComponent(baseCode)}*&select=id,estatus_pago`,
            { headers: supaHeaders() }
        );
        const currentRows = checkResp.data || [];
        if (currentRows.length === 0) {
            return res.status(404).json({ ok: false, error: `No se encontró el boleto ${codigo}` });
        }

        const alreadyPaidTransf = currentRows.some(r => r.estatus_pago === 'PAGADO_TRANSFERENCIA' || r.estatus_pago === 'PAGADO_TRANSF');
        const nextPago = alreadyPaidTransf
            ? 'PAGADO_TRANSF'
            : (String(metodoPago || '').toUpperCase() === 'TRANSFERENCIA' ? 'PAGADO_TRANSF' : 'PAGADO_EFECTIVO');

        const resp = await axios.patch(
            `${SUPABASE_BASE}/rest/v1/reservaciones?codigo_reserva=like.${encodeURIComponent(baseCode)}*`,
            { estatus_abordaje: 'ABORDADO', estatus_pago: nextPago },
            { headers: supaHeaders({ 'Prefer': 'return=representation' }) }
        );

        return res.json({ ok: true, reservaciones: resp.data });
    } catch (err) {
        console.error('❌ Error en POST /api/abordar:', err.response?.data || err.message);
        return res.status(500).json({ ok: false, error: 'Error al registrar abordaje.' });
    }
});

// Aprobar transferencia desde panel de dueños y enviar boleto por WhatsApp
app.post('/api/aprobar-transferencia', async (req, res) => {
    try {
        const { codigo, skipWa } = req.body;
        if (!codigo) return res.status(400).json({ ok: false, error: 'Código requerido.' });

        const baseCode = codigo.split('-').slice(0, 2).join('-');
        const qResp = await axios.get(
            `${SUPABASE_BASE}/rest/v1/reservaciones?codigo_reserva=like.${encodeURIComponent(baseCode)}*&select=id,numero_asiento,viajes_diarios(fecha,corridas(origen,destino,hora_salida)),pasajeros(nombre,whatsapp_id,telefono),paradas(nombre_parada)`,
            { headers: supaHeaders() }
        );
        const rows = qResp.data || [];
        if (rows.length === 0) {
            return res.status(404).json({ ok: false, error: 'No se encontró la reservación.' });
        }

        await axios.patch(
            `${SUPABASE_BASE}/rest/v1/reservaciones?codigo_reserva=like.${encodeURIComponent(baseCode)}*`,
            { estatus_pago: 'PAGADO_TRANSF' },
            { headers: supaHeaders() }
        );
        transferActionsLog.set(baseCode, { action: 'APROBADO', por: 'Panel de Dueños', timestamp: Date.now() });

        const first = rows[0];
        const tel = formatMexicanPhone(first.pasajeros?.whatsapp_id || first.pasajeros?.telefono || '');
        const seatsTxt = rows.map(r => `#${r.numero_asiento}`).sort().join(', ');
        const c = first.viajes_diarios?.corridas || {};
        const fecha = first.viajes_diarios?.fecha || '';
        const horaRaw = c.hora_salida || '00:00:00';
        const h12 = formatHora12(horaRaw);
        const pasajero = first.pasajeros?.nombre || 'Pasajero';
        const origen = c.origen || 'Teziutlán';
        const destino = c.destino || 'Puebla';
        const bajada = first.paradas?.nombre_parada || 'Terminal / Base';
        const totalMXN = rows.length * PRECIO_BOLETO;
        const qrDataUrl = await QRCode.toDataURL(baseCode, { width: 220, margin: 1 });

        if (!skipWa && tel && !tel.startsWith('LOCAL') && !tel.startsWith('ABORDO') && WHATSAPP_TOKEN && PHONE_NUMBER_ID) {
            const qrUrl = `https://proyecto-movexa.onrender.com/api/boleto-oficial/${encodeURIComponent(baseCode)}`;
            const caption = `✅ *¡Transferencia Confirmada, ${pasajero}!*\nAquí tienes tu pase oficial *MOVEXA* 🙌\n\n🎟️ *Código:* ${baseCode}\n🚐 *Ruta:* ${origen} ➔ ${destino}\n📅 *Fecha:* ${fecha} (${h12})\n💺 *Asientos:* ${seatsTxt}\n💳 *Pago:* Transferencia Aprobada\n\nSolo muestra este código QR al abordar. ¡Que tengas un excelente viaje! ✨`;
            await sendImageMessage(tel, qrUrl, caption);
        }

        return res.json({
            ok: true,
            message: 'Transferencia aprobada.',
            ticketData: {
                codigo: baseCode,
                pasajero,
                telefono: tel,
                origen,
                destino,
                fecha,
                hora: h12,
                asientos: seatsTxt,
                count: rows.length,
                bajada,
                totalMXN,
                qrDataUrl
            }
        });
    } catch (err) {
        console.error('❌ Error en POST /api/aprobar-transferencia:', err.response?.data || err.message);
        return res.status(500).json({ ok: false, error: 'No se pudo aprobar la transferencia.' });
    }
});

// Cancelar boleto o marcar No Llegó (libera el asiento inmediatamente en Supabase)
app.post('/api/cancelar-reserva', async (req, res) => {
    try {
        const { codigo, motivo } = req.body;
        if (!codigo) return res.status(400).json({ ok: false, error: 'Código requerido.' });

        const baseCode = codigo.split('-').slice(0, 2).join('-');
        const qResp = await axios.get(
            `${SUPABASE_BASE}/rest/v1/reservaciones?codigo_reserva=like.${encodeURIComponent(baseCode)}*&select=id,pasajeros(whatsapp_id,telefono)`,
            { headers: supaHeaders() }
        );
        const rows = qResp.data || [];
        if (rows.length === 0) {
            return res.status(404).json({ ok: false, error: 'No se encontró la reservación.' });
        }

        if (String(motivo || '').toUpperCase() === 'NO_LLEGO') {
            const tel = formatMexicanPhone(rows[0].pasajeros?.whatsapp_id || rows[0].pasajeros?.telefono || '');
            if (tel && !tel.startsWith('LOCAL') && !tel.startsWith('ABORDO')) {
                noShowCounts.set(tel, (noShowCounts.get(tel) || 0) + 1);
            }
        }

        await axios.delete(
            `${SUPABASE_BASE}/rest/v1/reservaciones?codigo_reserva=like.${encodeURIComponent(baseCode)}*`,
            { headers: supaHeaders() }
        );

        return res.json({ ok: true, message: 'Asiento liberado correctamente.' });
    } catch (err) {
        console.error('❌ Error en POST /api/cancelar-reserva:', err.response?.data || err.message);
        return res.status(500).json({ ok: false, error: 'No se pudo cancelar la reservación.' });
    }
});

// Mover reservación a otro horario o fecha (mismo código, reasigna asientos si están ocupados)
app.post('/api/mover-horario', async (req, res) => {
    try {
        const { codigo, nuevaCorrida, nuevaFecha, nuevosAsientos, paradaId } = req.body;
        if (!codigo || !nuevaCorrida || !nuevaFecha) {
            return res.status(400).json({ ok: false, error: 'Faltan datos para mover la corrida.' });
        }

        const baseCode = codigo.split('-').slice(0, 2).join('-');
        const qResp = await axios.get(
            `${SUPABASE_BASE}/rest/v1/reservaciones?codigo_reserva=like.${encodeURIComponent(baseCode)}*&select=id,numero_asiento,pasajeros(nombre,whatsapp_id,telefono)`,
            { headers: supaHeaders() }
        );
        const rows = qResp.data || [];
        if (rows.length === 0) {
            return res.status(404).json({ ok: false, error: 'No se encontró el boleto.' });
        }

        const targetViaje = await getOrCreateViaje(nuevaCorrida, nuevaFecha);
        const occResp = await axios.get(
            `${SUPABASE_BASE}/rest/v1/reservaciones?viaje_id=eq.${targetViaje.id}&select=numero_asiento`,
            { headers: supaHeaders() }
        );
        const occupied = new Set((occResp.data || []).map(r => r.numero_asiento));
        const maxSeats = targetViaje.unidad_id === 1 ? 13 : 15;

        const preferredSeats = Array.isArray(nuevosAsientos) ? nuevosAsientos.map(Number).filter(n => n >= 1 && n <= maxSeats) : [];
        const newSeats = [];
        for (let idx = 0; idx < rows.length; idx++) {
            const r = rows[idx];
            let assigned = preferredSeats[idx] || r.numero_asiento;
            if (occupied.has(assigned) || assigned > maxSeats) {
                assigned = null;
                for (let s = 1; s <= maxSeats; s++) {
                    if (!occupied.has(s)) {
                        assigned = s;
                        break;
                    }
                }
            }
            if (!assigned) {
                return res.status(409).json({ ok: false, error: 'La nueva corrida no tiene suficientes asientos libres.' });
            }
            occupied.add(assigned);
            newSeats.push({ id: r.id, seat: assigned });
        }

        const info = CORRIDA_MAP[nuevaCorrida] || { label: nuevaCorrida };
        const patchBase = { viaje_id: targetViaje.id };
        let stopNameUpdated = null;
        if (paradaId) {
            stopNameUpdated = resolveStopName(info, paradaId);
            const stopIdResolved = await resolveStopId(stopNameUpdated);
            if (stopIdResolved) patchBase.parada_descenso_id = stopIdResolved;
        }

        for (const item of newSeats) {
            await axios.patch(
                `${SUPABASE_BASE}/rest/v1/reservaciones?id=eq.${item.id}`,
                { ...patchBase, numero_asiento: item.seat },
                { headers: supaHeaders() }
            );
        }

        const tel = formatMexicanPhone(rows[0].pasajeros?.whatsapp_id || rows[0].pasajeros?.telefono || '');
        const seatsTxt = newSeats.map(x => `#${x.seat}`).join(', ');
        if (tel && !tel.startsWith('LOCAL') && !tel.startsWith('ABORDO') && WHATSAPP_TOKEN && PHONE_NUMBER_ID) {
            await sendTextMessage(
                tel,
                `🔄 *¡Listo, ${rows[0].pasajeros?.nombre || 'Pasajero'}! Actualizamos tu viaje* ✨\n\n🎟️ *Código:* ${baseCode}\n📅 *Nueva fecha:* ${nuevaFecha}\n🕒 *Nuevo horario:* ${info.label}\n💺 *Asientos:* ${seatsTxt}\n\nTu mismo código QR sigue siendo válido para abordar. ¡Nos vemos pronto! 🚐`
            );
        }

        const qrDataUrl = await QRCode.toDataURL(baseCode, { width: 240, margin: 2 });
        return res.json({
            ok: true,
            codigo: baseCode,
            nombre: rows[0].pasajeros?.nombre || 'Pasajero',
            origen: info.origen || 'Teziutlán',
            destino: info.destino || 'Puebla',
            fecha: nuevaFecha,
            hora: formatHora12(info.hora),
            bajada: stopNameUpdated,
            asientos: newSeats.map(x => x.seat),
            horario: info.label,
            qrDataUrl
        });
    } catch (err) {
        console.error('❌ Error en POST /api/mover-horario:', err.response?.data || err.message);
        return res.status(500).json({ ok: false, error: 'No se pudo cambiar el horario.' });
    }
});

// Cancelar o reactivar una corrida completa para una fecha
app.post('/api/corrida-estatus', async (req, res) => {
    try {
        const fecha = String(req.body?.fecha || getTodayMexico()).trim();
        const corrida = String(req.body?.corrida || '').trim();
        const estatus = String(req.body?.estatus || '').toUpperCase() === 'CANCELADO' ? 'CANCELADO' : 'PROGRAMADO';
        if (!CORRIDA_MAP[corrida]) {
            return res.status(400).json({ ok: false, error: 'Corrida inválida.' });
        }
        const viaje = await getOrCreateViaje(corrida, fecha);
        await axios.patch(
            `${SUPABASE_BASE}/rest/v1/viajes_diarios?id=eq.${viaje.id}`,
            { estatus },
            { headers: supaHeaders() }
        );
        return res.json({ ok: true, fecha, corrida, estatus });
    } catch (err) {
        console.error('❌ Error en POST /api/corrida-estatus:', err.response?.data || err.message);
        return res.status(500).json({ ok: false, error: 'No se pudo actualizar el estado de la corrida.' });
    }
});

// Enviar reporte de salida de la corrida al WhatsApp de base (imagen PNG o texto)
app.post('/api/reporte-salida', async (req, res) => {
    try {
        const { resumenTexto, imageBase64, caption } = req.body;
        if (!resumenTexto && !imageBase64) return res.status(400).json({ ok: false, error: 'Resumen vacío.' });

        if (CLARA_WHATSAPP && WHATSAPP_TOKEN && PHONE_NUMBER_ID) {
            if (imageBase64) {
                const cleanBase64 = imageBase64.replace(/^data:image\/\w+;base64,/, '');
                const reportKey = `REPORTE-${Date.now()}`;
                ticketImages.set(reportKey, Buffer.from(cleanBase64, 'base64'));
                setTimeout(() => ticketImages.delete(reportKey), 30 * 60 * 1000);
                const imgUrl = `https://proyecto-movexa.onrender.com/api/boleto-img/${encodeURIComponent(reportKey)}`;
                await sendImageMessage(CLARA_WHATSAPP, imgUrl, caption || resumenTexto || '🚐 Hoja de Corte MOVEXA');
                return res.json({ ok: true, sentViaBot: true, sentImage: true, claraWhatsapp: CLARA_WHATSAPP });
            }
            await sendTextMessage(CLARA_WHATSAPP, resumenTexto);
            return res.json({ ok: true, sentViaBot: true, sentImage: false, claraWhatsapp: CLARA_WHATSAPP });
        }
        return res.json({ ok: true, sentViaBot: false, claraWhatsapp: CLARA_WHATSAPP });
    } catch (err) {
        console.error('❌ Error en POST /api/reporte-salida:', err.message);
        return res.json({ ok: true, sentViaBot: false, claraWhatsapp: CLARA_WHATSAPP });
    }
});

app.post('/api/exportar-sheets', async (req, res) => {
    try {
        if (!SHEETS_WEBHOOK_URL) {
            return res.status(400).json({ ok: false, error: 'Falta configurar SHEETS_WEBHOOK_URL en Render.' });
        }
        const fecha = req.body?.fecha || getTodayMexico();
        const reservaciones = Array.isArray(req.body?.reservaciones) ? req.body.reservaciones : [];
        const canceladas = Array.isArray(req.body?.canceladas) ? req.body.canceladas : [];
        const precio = Number(req.body?.precioBoleto) || PRECIO_BOLETO;

        const resp = await axios.post(
            SHEETS_WEBHOOK_URL,
            { fecha, precioBoleto: precio, reservaciones, canceladas },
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

// Redirección permanente para el QR impreso en tarjetas de presentación
app.get('/bot', (req, res) => {
    const targetNum = BOT_WHATSAPP_NUMBER || CLARA_WHATSAPP;
    if (!targetNum) {
        return res.status(503).send('Falta configurar BOT_WHATSAPP_NUMBER en Render.');
    }
    const text = encodeURIComponent('Hola');
    return res.redirect(302, `https://wa.me/${targetNum}?text=${text}`);
});

// QR en alta resolución listo para imprimir en tarjetas (apunta al enlace permanente /bot)
app.get('/api/qr-bot', async (req, res) => {
    try {
        const botUrl = 'https://proyecto-movexa.onrender.com/bot';
        const pngBuffer = await QRCode.toBuffer(botUrl, { width: 800, margin: 2 });
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'public, max-age=3600');
        return res.send(pngBuffer);
    } catch (err) {
        return res.status(500).send('Error generando QR del bot');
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

function escapeXml(str) {
    return String(str || '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&apos;');
}

function buildTicketSvg(detail, qrDataUrl) {
    const isFromPuebla = String(detail.origen || '').toLowerCase().includes('puebla');
    const fromCode = isFromPuebla ? 'PUE' : 'TEZ';
    const fromCity = isFromPuebla ? 'Puebla' : 'Teziutlán';
    const toCode = isFromPuebla ? 'TEZ' : 'PUE';
    const toCity = isFromPuebla ? 'Teziutlán' : 'Puebla';
    const seatsTxt = detail.asientosTxt || '#1';
    const totalCount = detail.asientos?.length || 1;
    const totalMXN = (totalCount * PRECIO_BOLETO).toLocaleString('es-MX', { minimumFractionDigits: 2 });
    const pasajero = String(detail.nombre || 'Pasajero').slice(0, 28);
    const bajada = String(detail.bajada || 'Terminal / Base').slice(0, 26);
    const fecha = detail.fecha || getTodayMexico();
    const hora = detail.hora12 || '—';
    const pagoLabel = detail.estatusPago === 'PAGADO_TRANSF' ? 'TRANSFERENCIA APROBADA' : 'PAGO EN EFECTIVO AL ABORDAR';
    const badgeColor = detail.estatusPago === 'PAGADO_TRANSF' ? '#10b981' : '#f59e0b';
    const badgeText = detail.estatusPago === 'PAGADO_TRANSF' ? 'CONFIRMADO' : 'APARTADO';

    return `<?xml version="1.0" encoding="UTF-8"?>
<svg width="720" height="1040" viewBox="0 0 720 1040" xmlns="http://www.w3.org/2000/svg">
  <defs>
    <linearGradient id="bgGrad" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0%" stop-color="#1d4ed8"/>
      <stop offset="100%" stop-color="#1e3a8a"/>
    </linearGradient>
    <style>
      .sans { font-family: DejaVu Sans, Liberation Sans, Arial, Helvetica, sans-serif; }
      .mono { font-family: DejaVu Sans Mono, Liberation Mono, Courier New, monospace; }
    </style>
  </defs>

  <!-- Fondo azul redondeado -->
  <rect x="0" y="0" width="720" height="1040" rx="36" fill="url(#bgGrad)"/>

  <!-- Header MOVEXA -->
  <text x="52" y="72" class="sans" font-size="34" font-weight="800" fill="#ffffff" letter-spacing="2">MOVEXA</text>
  <text x="216" y="70" class="sans" font-size="18" font-weight="600" fill="#bae6fd">· Pase Oficial</text>
  <rect x="506" y="40" width="162" height="44" rx="22" fill="${badgeColor}"/>
  <text x="587" y="69" class="sans" font-size="16" font-weight="800" fill="#ffffff" text-anchor="middle" letter-spacing="1">${badgeText}</text>

  <!-- Tarjeta blanca interior -->
  <rect x="40" y="108" width="640" height="888" rx="32" fill="#ffffff"/>

  <!-- Fila 1: Pasajero y Asientos -->
  <text x="82" y="156" class="sans" font-size="15" font-weight="700" fill="#94a3b8" letter-spacing="1">PASAJERO</text>
  <text x="82" y="194" class="sans" font-size="28" font-weight="800" fill="#0f172a">${escapeXml(pasajero)}</text>

  <text x="638" y="156" class="sans" font-size="15" font-weight="700" fill="#94a3b8" text-anchor="end" letter-spacing="1">ASIENTOS</text>
  <text x="638" y="196" class="mono" font-size="30" font-weight="700" fill="#2563eb" text-anchor="end">${escapeXml(seatsTxt)}</text>

  <!-- Separador sutil -->
  <line x1="72" y1="226" x2="648" y2="226" stroke="#f1f5f9" stroke-width="2"/>

  <!-- Banda de ruta -->
  <rect x="40" y="228" width="640" height="148" fill="#f8fafc"/>
  <text x="82" y="270" class="sans" font-size="15" font-weight="700" fill="#94a3b8" letter-spacing="1">ORIGEN</text>
  <text x="82" y="320" class="sans" font-size="46" font-weight="800" fill="#0f172a">${fromCode}</text>
  <text x="82" y="352" class="sans" font-size="20" font-weight="600" fill="#64748b">${fromCity}</text>

  <line x1="230" y1="304" x2="490" y2="304" stroke="#93c5fd" stroke-width="4" stroke-dasharray="10,10"/>
  <circle cx="360" cy="304" r="24" fill="#2563eb"/>
  <text x="360" y="311" class="sans" font-size="22" font-weight="800" fill="#ffffff" text-anchor="middle">&#10148;</text>

  <text x="638" y="270" class="sans" font-size="15" font-weight="700" fill="#94a3b8" text-anchor="end" letter-spacing="1">DESTINO</text>
  <text x="638" y="320" class="sans" font-size="46" font-weight="800" fill="#0f172a" text-anchor="end">${toCode}</text>
  <text x="638" y="352" class="sans" font-size="20" font-weight="600" fill="#64748b" text-anchor="end">${toCity}</text>

  <line x1="40" y1="376" x2="680" y2="376" stroke="#e2e8f0" stroke-width="2"/>

  <!-- Grid 2x2 de detalles -->
  <text x="82" y="422" class="sans" font-size="14" font-weight="700" fill="#94a3b8" letter-spacing="1">FECHA</text>
  <text x="82" y="454" class="sans" font-size="24" font-weight="800" fill="#0f172a">${escapeXml(fecha)}</text>

  <text x="638" y="422" class="sans" font-size="14" font-weight="700" fill="#94a3b8" text-anchor="end" letter-spacing="1">SALIDA</text>
  <text x="638" y="454" class="sans" font-size="24" font-weight="800" fill="#0f172a" text-anchor="end">${escapeXml(hora)}</text>

  <text x="82" y="508" class="sans" font-size="14" font-weight="700" fill="#94a3b8" letter-spacing="1">BAJADA</text>
  <text x="82" y="540" class="sans" font-size="22" font-weight="700" fill="#1e293b">${escapeXml(bajada)}</text>

  <text x="638" y="508" class="sans" font-size="14" font-weight="700" fill="#94a3b8" text-anchor="end" letter-spacing="1">TOTAL (${totalCount})</text>
  <text x="638" y="540" class="mono" font-size="24" font-weight="700" fill="#059669" text-anchor="end">$${escapeXml(totalMXN)} MXN</text>

  <!-- Línea de corte con muescas -->
  <line x1="76" y1="588" x2="644" y2="588" stroke="#cbd5e1" stroke-width="3" stroke-dasharray="10,10"/>
  <circle cx="40" cy="588" r="22" fill="#1d4ed8"/>
  <circle cx="680" cy="588" r="22" fill="#1d4ed8"/>

  <!-- Contenedor QR -->
  <rect x="208" y="618" width="304" height="304" rx="20" fill="#ffffff" stroke="#e2e8f0" stroke-width="3"/>
  <image x="220" y="630" width="280" height="280" href="${qrDataUrl}"/>

  <!-- Código y estatus -->
  <text x="360" y="956" class="mono" font-size="24" font-weight="700" fill="#0f172a" text-anchor="middle" letter-spacing="2">${escapeXml(detail.codigo)}</text>
  <text x="360" y="982" class="sans" font-size="15" font-weight="700" fill="#475569" text-anchor="middle">${escapeXml(pagoLabel)} · Muestra este pase al abordar</text>
</svg>`;
}

// Boleto digital completo generado en servidor (para envíos automáticos al aprobar transferencia)
app.get('/api/boleto-oficial/:codigo', async (req, res) => {
    try {
        const codigo = String(req.params.codigo || '').trim().toUpperCase();
        const qrDataUrl = await QRCode.toDataURL(codigo, { width: 320, margin: 1 });

        if (!sharp) {
            const pngBuffer = await QRCode.toBuffer(codigo, { width: 360, margin: 2 });
            res.setHeader('Content-Type', 'image/png');
            return res.send(pngBuffer);
        }

        const detail = await getReservationDetailsByCode(codigo);
        if (!detail) {
            const pngBuffer = await QRCode.toBuffer(codigo, { width: 360, margin: 2 });
            res.setHeader('Content-Type', 'image/png');
            return res.send(pngBuffer);
        }

        const svg = buildTicketSvg(detail, qrDataUrl);
        const pngBuffer = await sharp(Buffer.from(svg)).png().toBuffer();
        res.setHeader('Content-Type', 'image/png');
        res.setHeader('Cache-Control', 'no-cache');
        return res.send(pngBuffer);
    } catch (err) {
        console.error('❌ Error en GET /api/boleto-oficial/:codigo:', err.message);
        const fallback = await QRCode.toBuffer(String(req.params.codigo || 'MOVEXA'), { width: 360, margin: 2 });
        res.setHeader('Content-Type', 'image/png');
        return res.send(fallback);
    }
});

// Consultar una reservación por código (para modo reagendar en webview_asientos.html)
app.get('/api/reserva/:codigo', async (req, res) => {
    try {
        const codigo = String(req.params.codigo || '').trim().toUpperCase();
        const detail = await getReservationDetailsByCode(codigo);
        if (!detail) {
            return res.status(404).json({ ok: false, error: 'No se encontró una reservación activa con ese código.' });
        }
        return res.json({ ok: true, reserva: detail });
    } catch (err) {
        console.error('❌ Error en GET /api/reserva/:codigo:', err.response?.data || err.message);
        return res.status(500).json({ ok: false, error: 'No se pudo consultar la reservación.' });
    }
});

// Endpoint de prueba para disparar el recordatorio con botones al instante sin esperar 30 min antes
app.get('/api/probar-recordatorio', async (req, res) => {
    try {
        if (!WHATSAPP_TOKEN || !PHONE_NUMBER_ID) {
            return res.status(400).json({ ok: false, error: 'Faltan variables WHATSAPP_TOKEN o WHATSAPP_PHONE_ID en Render.' });
        }
        const codigo = String(req.query.codigo || '').trim().toUpperCase();
        const telefono = formatMexicanPhone(req.query.telefono || '');
        const forceTemplate = req.query.plantilla === '1';

        let target = null;
        if (codigo) {
            target = await getReservationDetailsByCode(codigo);
        } else if (telefono) {
            const list = await findActiveReservationsByPhone(telefono);
            if (list.length > 0) {
                target = {
                    ...list[0],
                    tienePendienteEfectivo: list[0].estatusPago === 'PENDIENTE'
                };
            }
        } else {
            return res.status(400).json({ ok: false, error: 'Envía ?codigo=MOVEXA-XXXXXX o ?telefono=521XXXXXXXXXX en la URL.' });
        }

        if (!target || !target.tel || target.tel.startsWith('LOCAL') || target.tel.startsWith('ABORDO')) {
            return res.status(404).json({ ok: false, error: 'No se encontró una reservación activa con número de WhatsApp válido.' });
        }

        const result = await sendTripReminderMessage(target, forceTemplate);
        return res.json({
            ok: true,
            codigo: target.codigo,
            enviadoA: target.tel,
            modo: result.mode,
            mensaje: 'Recordatorio de prueba enviado a WhatsApp.'
        });
    } catch (err) {
        console.error('❌ Error en GET /api/probar-recordatorio:', err.response?.data || err.message);
        return res.status(500).json({ ok: false, error: 'No se pudo enviar el recordatorio de prueba.' });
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

async function handleConfirmTrip(from, baseCode) {
    const detail = await getReservationDetailsByCode(baseCode);
    if (!detail) {
        await sendTextMessage(
            from,
            `🤔 No encontramos una reservación activa con el código *${baseCode}*. Si necesitas ayuda o quieres apartar otro lugar, escribe *hola* y con gusto te atendemos. 🚐`
        );
        return;
    }
    const notaPago = detail.tienePendienteEfectivo
        ? '\n\n💡 *Recuerda:* Tu pago es en efectivo al abordar, porfa preséntate *15 minutos antes* para asegurar tu lugar.'
        : '';
    await sendTextMessage(
        from,
        `🙌 *¡Perfecto, ${detail.nombre}!* Confirmamos que sí viajas con nosotros.\n\n🎟️ *Código:* ${detail.codigo}\n🚐 *Ruta:* ${detail.ruta}\n🕒 *Salida:* ${detail.hora12}\n💺 *Asientos:* ${detail.asientosTxt}${notaPago}\n\n¡Te esperamos a bordo! ✨`
    );
}

async function handleCancelTrip(from, baseCode) {
    const detail = await getReservationDetailsByCode(baseCode);
    if (!detail) {
        await sendTextMessage(
            from,
            `ℹ️ Esa reservación (*${baseCode}*) ya había sido cancelada o ya no está activa. Si deseas reservar de nuevo, escribe *hola*. 😊`
        );
        return;
    }
    await axios.delete(
        `${SUPABASE_BASE}/rest/v1/reservaciones?codigo_reserva=like.${encodeURIComponent(detail.codigo)}*`,
        { headers: supaHeaders() }
    );
    await sendTextMessage(
        from,
        `✅ *Reservación cancelada, ${detail.nombre}.*\n\nLiberamos tus lugares (*${detail.asientosTxt}*) de la corrida *${detail.ruta}* (${detail.fecha} · ${detail.hora12}) con código *${detail.codigo}*.\n\nGracias por avisarnos con tiempo 💚 Cuando quieras volver a viajar con *MOVEXA*, solo escríbenos *hola*. 🚐✨`
    );
}

async function sendPaymentInstructionsToUser(from) {
    const activas = await findActiveReservationsByPhone(from);
    const pendiente = activas.find(r => r.estatusPago === 'PENDIENTE_TRANSF' || r.estatusPago === 'PENDIENTE') || activas[0];

    if (pendiente) {
        const msg = `¡Con gusto! 😊 Aquí tienes los datos para completar el pago de tu reservación:\n\n🎟️ *Tu código (ponlo en el concepto):* ${pendiente.codigo}\n🚐 *Ruta:* ${pendiente.ruta}\n📅 *Fecha:* ${pendiente.fecha} · ${pendiente.hora12}\n💺 *Asientos:* ${pendiente.asientosTxt}\n💰 *Total:* $${pendiente.totalMXN.toLocaleString('es-MX', { minimumFractionDigits: 2 })} MXN\n${DATOS_PAGO}\n\n📸 *Envía tu comprobante (foto o PDF) aquí mismo en este chat* para enviarlo a validación y activar tu pase QR al instante.`;
        await sendTextMessage(from, msg);
        return;
    }

    const msgSinReserva = `¡Claro que sí! 😊 Aquí tienes nuestros datos para pago por transferencia bancaria:\n${DATOS_PAGO}\n\nSi todavía no apartas tu lugar, escríbenos *hola* para elegir tus asientos. Cuando ya tengas tu código *MOVEXA*, mándanos tu comprobante *aquí mismo en este chat*. 🚐`;
    await sendTextMessage(from, msgSinReserva);
}

async function handleIncomingReceipt(from, messageType, mediaObj) {
    const reviewers = getReviewerList();
    const captionRaw = String(mediaObj?.caption || '').trim();
    const codeMatch = captionRaw.match(/MOVEXA-\d+/i);

    let target = null;
    if (codeMatch) {
        target = await getReservationDetailsByCode(codeMatch[0].toUpperCase());
    }
    if (!target) {
        const activas = await findActiveReservationsByPhone(from);
        target = activas.find(r => r.estatusPago === 'PENDIENTE_TRANSF' || r.estatusPago === 'PENDIENTE') || activas[0] || null;
    }

    if (!target) {
        await sendTextMessage(
            from,
            `📩 Recibimos tu archivo, pero no encontramos una reservación activa ligada a este número.\n\nSi reservaste desde otro teléfono, reenvíanos la foto escribiendo tu código (ejemplo: *MOVEXA-123456*) en el comentario, o escribe *hola* para apartar tu lugar. 🚐`
        );
        return;
    }

    receiptsSubmitted.add(target.codigo);

    if (target.estatusPago === 'PAGADO_TRANSF') {
        await sendTextMessage(
            from,
            `✅ Tu boleto *${target.codigo}* ya aparece como *pagado y aprobado*. No necesitas reenviar comprobante. 🙌`
        );
        return;
    }

    const totalMXN = (target.asientos?.length || 1) * PRECIO_BOLETO;
    const summaryCaption = `🧾 *Nuevo Comprobante MOVEXA*\n🎟️ *Código:* ${target.codigo}\n👤 *Pasajero:* ${target.nombre}\n📞 *Tel:* ${target.tel || from}\n🚐 *Ruta:* ${target.ruta}\n📅 *Fecha:* ${target.fecha} · ${target.hora12}\n💺 *Asientos:* ${target.asientosTxt}\n💰 *Total:* $${totalMXN.toLocaleString('es-MX', { minimumFractionDigits: 2 })} MXN`;

    if (reviewers.length === 0) {
        await sendTextMessage(
            from,
            `📩 ¡Recibimos tu comprobante del código *${target.codigo}*! En breve nuestro equipo lo validará y te enviará tu pase QR por aquí. 🙌`
        );
        return;
    }

    const mediaId = mediaObj?.id;
    const docFilename = mediaObj?.filename || `comprobante_${target.codigo}.pdf`;

    for (const rev of reviewers) {
        if (mediaId) {
            if (messageType === 'image') {
                await sendMediaByIdMessage(rev.tel, 'image', mediaId, summaryCaption);
            } else {
                await sendMediaByIdMessage(rev.tel, 'document', mediaId, summaryCaption, docFilename);
            }
        } else {
            await sendTextMessage(rev.tel, summaryCaption);
        }

        await sendInteractiveButtons(
            rev.tel,
            '🧾 Validar Transferencia',
            `Boleto *${target.codigo}* · ${target.nombre}\n💰 $${totalMXN.toLocaleString('es-MX', { minimumFractionDigits: 2 })} MXN · ${target.asientosTxt}\n📅 ${target.fecha} · ${target.hora12}\n\n¿Confirmas que cayó en la cuenta?`,
            'La primera que confirme bloquea este botón',
            [
                { id: `APPROVE_TRANSF_${target.codigo}`, title: '✅ Aprobar' },
                { id: `REJECT_TRANSF_${target.codigo}`, title: '❌ Rechazar' }
            ]
        );
    }

    await sendTextMessage(
        from,
        `📩 *¡Comprobante recibido, ${target.nombre}!*\n\nYa lo enviamos a nuestro equipo para validar tu transferencia del boleto *${target.codigo}* ($${totalMXN.toLocaleString('es-MX', { minimumFractionDigits: 2 })} MXN).\n\nEn cuanto quede confirmado recibirás tu *boleto QR oficial* por aquí mismo. ✨`
    );
}

async function handleReviewerTransferDecision(from, baseCode, decision) {
    const reviewer = getReviewerByPhone(from);
    if (!reviewer) {
        await sendTextMessage(from, '⚠️ Solo las encargadas autorizadas pueden aprobar o rechazar transferencias.');
        return;
    }

    const detail = await getReservationDetailsByCode(baseCode);
    if (!detail) {
        await sendTextMessage(from, `ℹ️ El boleto *${baseCode}* ya no está activo o fue cancelado.`);
        return;
    }

    const prevAction = transferActionsLog.get(baseCode);
    const totalMXN = (detail.asientos?.length || 1) * PRECIO_BOLETO;
    const otherReviewers = getReviewerList().filter(r => r.tel !== reviewer.tel);

    if (detail.estatusPago === 'PAGADO_TRANSF') {
        const who = prevAction?.por || 'otra encargada';
        await sendTextMessage(from, `🔒 Este boleto (*${baseCode}*) ya fue *aprobado por ${who}*. No hace falta hacer nada más.`);
        return;
    }

    if (decision === 'APPROVE') {
        await axios.patch(
            `${SUPABASE_BASE}/rest/v1/reservaciones?codigo_reserva=like.${encodeURIComponent(baseCode)}*`,
            { estatus_pago: 'PAGADO_TRANSF' },
            { headers: supaHeaders() }
        );
        transferActionsLog.set(baseCode, { action: 'APROBADO', por: reviewer.nombre, timestamp: Date.now() });

        if (detail.tel && !detail.tel.startsWith('LOCAL') && !detail.tel.startsWith('ABORDO')) {
            const qrUrl = `https://proyecto-movexa.onrender.com/api/boleto-oficial/${encodeURIComponent(baseCode)}`;
            const caption = `✅ *¡Transferencia Confirmada, ${detail.nombre}!*\nAquí tienes tu pase oficial *MOVEXA* 🙌\n\n🎟️ *Código:* ${baseCode}\n🚐 *Ruta:* ${detail.ruta}\n📅 *Fecha:* ${detail.fecha} (${detail.hora12})\n💺 *Asientos:* ${detail.asientosTxt}\n💳 *Pago:* Transferencia Aprobada\n\nSolo muestra este código QR al abordar. ¡Que tengas un excelente viaje! ✨`;
            await sendImageMessage(detail.tel, qrUrl, caption);
        }

        await sendTextMessage(
            reviewer.tel,
            `✅ *¡Listo, ${reviewer.nombre}!* Aprobaste el pago de *${baseCode}* (${detail.nombre} · $${totalMXN.toLocaleString('es-MX', { minimumFractionDigits: 2 })} MXN) y ya enviamos su pase QR al pasajero.`
        );

        for (const other of otherReviewers) {
            await sendTextMessage(
                other.tel,
                `ℹ️ *${reviewer.nombre}* ya aprobó la transferencia del boleto *${baseCode}* (${detail.nombre} · $${totalMXN.toLocaleString('es-MX', { minimumFractionDigits: 2 })} MXN). El pase QR ya fue enviado.`
            );
        }
        return;
    }

    if (decision === 'REJECT') {
        if (prevAction?.action === 'RECHAZADO') {
            await sendTextMessage(from, `🔒 Este comprobante (*${baseCode}*) ya fue marcado como *rechazado por ${prevAction.por}*.`);
            return;
        }
        transferActionsLog.set(baseCode, { action: 'RECHAZADO', por: reviewer.nombre, timestamp: Date.now() });

        if (detail.tel && !detail.tel.startsWith('LOCAL') && !detail.tel.startsWith('ABORDO')) {
            await sendTextMessage(
                detail.tel,
                `⚠️ *No pudimos validar tu comprobante* del boleto *${baseCode}* (${detail.ruta} · ${detail.fecha} ${detail.hora12}).\n\nPor favor revisa que la imagen sea legible y coincida el monto (*$${totalMXN.toLocaleString('es-MX', { minimumFractionDigits: 2 })} MXN*), y envíala de nuevo por este chat. Si ya pagaste, con gusto lo revisamos. 🙌`
            );
        }

        await sendTextMessage(
            reviewer.tel,
            `❌ Marcaste como rechazado el comprobante de *${baseCode}* (${detail.nombre}). Ya le avisamos al pasajero para que lo verifique.`
        );

        for (const other of otherReviewers) {
            await sendTextMessage(
                other.tel,
                `ℹ️ *${reviewer.nombre}* marcó como rechazado el comprobante del boleto *${baseCode}* (${detail.nombre}). Se pidió al pasajero reenviarlo.`
            );
        }
    }
}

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
                    const rawText = message.text.body.trim();
                    const text = rawText.toLowerCase();

                    if (text.includes('probar recordatorio') || text.includes('test recordatorio')) {
                        const activas = await findActiveReservationsByPhone(from);
                        if (activas.length === 0) {
                            await sendTextMessage(from, '⚠️ No tienes ninguna reservación activa a este número para probar el recordatorio. Haz primero una reserva de prueba en el mapa de asientos. 🚐');
                        } else {
                            await sendTripReminderMessage({
                                ...activas[0],
                                tienePendienteEfectivo: activas[0].estatusPago === 'PENDIENTE'
                            }, false);
                        }
                    } else if (
                        text.includes('transferencia') ||
                        text.includes('comprobante') ||
                        text.includes('deposito') ||
                        text.includes('depósito') ||
                        text.includes('pago') ||
                        text.includes('cuenta')
                    ) {
                        await sendPaymentInstructionsToUser(from);
                    } else if (text.includes('cancelar') || text.includes('cancelación') || text.includes('cancelacion')) {
                        const activas = await findActiveReservationsByPhone(from);
                        if (activas.length === 0) {
                            await sendTextMessage(
                                from,
                                `😊 Revisamos tu número y no tienes reservaciones pendientes por cancelar.\n\nSi quieres apartar un nuevo viaje, escríbenos *hola* y con gusto te ayudamos. 🚐`
                            );
                        } else if (activas.length === 1) {
                            const r = activas[0];
                            await sendInteractiveButtons(
                                from,
                                '🗑️ Cancelar Reservación',
                                `Encontramos tu próximo viaje:\n\n🎟️ *Código:* ${r.codigo}\n🚐 *Ruta:* ${r.ruta}\n📅 *Fecha:* ${r.fecha} · ${r.hora12}\n💺 *Asientos:* ${r.asientosTxt}\n\n¿Confirmas que deseas cancelar y liberar tus lugares?`,
                                'MOVEXA Transporte Express',
                                [
                                    { id: `CONFIRM_CANCEL_${r.codigo}`, title: '✅ Sí, cancelar' },
                                    { id: `KEEP_VIAJE_${r.codigo}`, title: '🔙 Mantener viaje' }
                                ]
                            );
                        } else {
                            const rows = activas.slice(0, 10).map(r => ({
                                id: `PICK_CANCEL_${r.codigo}`,
                                title: `${r.codigo} (${r.asientosTxt})`.slice(0, 24),
                                description: `${r.fecha} ${r.hora12} · ${r.ruta}`.slice(0, 72)
                            }));
                            await sendInteractiveList(
                                from,
                                '🗑️ ¿Qué viaje quieres cancelar?',
                                'Tienes más de una reservación activa. Selecciona cuál deseas cancelar para confirmar:',
                                'MOVEXA Transporte Express',
                                'Elegir viaje',
                                rows
                            );
                        }
                    } else if (text.includes('cambiar') || text.includes('cambio') || text.includes('reagendar') || text.includes('mover')) {
                        const activas = await findActiveReservationsByPhone(from);
                        if (activas.length === 0) {
                            await sendTextMessage(
                                from,
                                `😊 No encontramos reservaciones activas ligadas a este número para cambiar. Escribe *hola* si deseas hacer una nueva reserva. 🚐`
                            );
                        } else if (activas.length === 1) {
                            const r = activas[0];
                            const origenSlug = r.origen.toLowerCase().includes('puebla') ? 'Puebla' : 'Teziutlan';
                            const urlCambio = `https://proyecto-movexa.onrender.com/webview_asientos.html?reagendar=${encodeURIComponent(r.codigo)}&origen=${origenSlug}&phone=${from}`;
                            await sendCtaUrlButton(
                                from,
                                '🔄 Cambiar Horario / Fecha',
                                `¡Claro! 😊 Ubicamos tu boleto *${r.codigo}*:\n\n🚐 *Ruta:* ${r.ruta}\n📅 *Actual:* ${r.fecha} · ${r.hora12}\n💺 *Asientos:* ${r.asientosTxt}\n\nToca el botón de abajo para elegir tu nueva fecha, horario y asientos al instante. Tu mismo código QR seguirá funcionando. ✨`,
                                'Cambiar mi horario',
                                urlCambio
                            );
                        } else {
                            const rows = activas.slice(0, 10).map(r => ({
                                id: `PICK_CHANGE_${r.codigo}`,
                                title: `${r.codigo} (${r.asientosTxt})`.slice(0, 24),
                                description: `${r.fecha} ${r.hora12} · ${r.ruta}`.slice(0, 72)
                            }));
                            await sendInteractiveList(
                                from,
                                '🔄 ¿Qué viaje quieres cambiar?',
                                'Tienes más de una reservación activa. Elige cuál deseas reagendar:',
                                'MOVEXA Transporte Express',
                                'Elegir viaje',
                                rows
                            );
                        }
                    } else if (text.includes('precio') || text.includes('costo') || text.includes('tarifa') || text.includes('cuanto') || text.includes('cuánto')) {
                        await sendTextMessage(
                            from,
                            `🎫 *Tarifa Oficial MOVEXA*\n\nEl pasaje individual en nuestra ruta *Teziutlán ↔ Puebla* es de *${TARIFA_BOLETO}*.\n\nEscríbenos *hola* cuando gustes para elegir tu horario y asiento favorito. 🚐✨`
                        );
                    } else {
                        await sendMainMenu(from);
                    }
                } else if (messageType === 'interactive') {
                    const buttonId = message.interactive?.button_reply?.id || '';
                    const listId = message.interactive?.list_reply?.id || '';
                    const actionId = buttonId || listId;

                    if (actionId === 'BTN_TEZ_PUE') {
                        await sendSeatLinkButton(
                            from,
                            '🚐 Teziutlán ➔ Puebla',
                            `¡Excelente elección! 😊\n\n🎟️ *Tarifa:* ${TARIFA_BOLETO} por asiento\n\nToca el botón de abajo para ver horarios disponibles y elegir tu asiento en el mapa. ✨`,
                            `https://proyecto-movexa.onrender.com/webview_asientos.html?origen=Teziutlan&phone=${from}`
                        );
                    } else if (actionId === 'BTN_PUE_TEZ') {
                        await sendSeatLinkButton(
                            from,
                            '🚐 Puebla ➔ Teziutlán',
                            `¡Con mucho gusto! 😊\n\n🎟️ *Tarifa:* ${TARIFA_BOLETO} por asiento\n\nToca el botón de abajo para ver horarios disponibles y elegir tu asiento en el mapa. ✨`,
                            `https://proyecto-movexa.onrender.com/webview_asientos.html?origen=Puebla&phone=${from}`
                        );
                    } else if (actionId === 'BTN_PAGOS') {
                        await sendPaymentInstructionsToUser(from);
                    } else if (actionId.startsWith('CONFIRM_VIAJE_')) {
                        const baseCode = actionId.replace('CONFIRM_VIAJE_', '');
                        await handleConfirmTrip(from, baseCode);
                    } else if (actionId.startsWith('CANCEL_VIAJE_') || actionId.startsWith('CONFIRM_CANCEL_')) {
                        const baseCode = actionId.replace('CANCEL_VIAJE_', '').replace('CONFIRM_CANCEL_', '');
                        await handleCancelTrip(from, baseCode);
                    } else if (actionId.startsWith('KEEP_VIAJE_')) {
                        const baseCode = actionId.replace('KEEP_VIAJE_', '');
                        await sendTextMessage(
                            from,
                            `👍 ¡Perfecto! Tu reservación *${baseCode}* sigue firme y tus lugares están seguros. ¡Nos vemos en tu viaje! 🚐✨`
                        );
                    } else if (actionId.startsWith('PICK_CANCEL_')) {
                        const baseCode = actionId.replace('PICK_CANCEL_', '');
                        const detail = await getReservationDetailsByCode(baseCode);
                        if (!detail) {
                            await sendTextMessage(from, `ℹ️ Ese boleto (*${baseCode}*) ya no está activo.`);
                        } else {
                            await sendInteractiveButtons(
                                from,
                                '🗑️ Confirmar Cancelación',
                                `¿Seguro que deseas cancelar tu boleto *${detail.codigo}*?\n\n🚐 *Ruta:* ${detail.ruta}\n📅 *Fecha:* ${detail.fecha} · ${detail.hora12}\n💺 *Asientos:* ${detail.asientosTxt}`,
                                'MOVEXA Transporte Express',
                                [
                                    { id: `CONFIRM_CANCEL_${detail.codigo}`, title: '✅ Sí, cancelar' },
                                    { id: `KEEP_VIAJE_${detail.codigo}`, title: '🔙 Mantener viaje' }
                                ]
                            );
                        }
                    } else if (actionId.startsWith('PICK_CHANGE_')) {
                        const baseCode = actionId.replace('PICK_CHANGE_', '');
                        const detail = await getReservationDetailsByCode(baseCode);
                        if (!detail) {
                            await sendTextMessage(from, `ℹ️ Ese boleto (*${baseCode}*) ya no está activo.`);
                        } else {
                            const origenSlug = detail.origen.toLowerCase().includes('puebla') ? 'Puebla' : 'Teziutlan';
                            const urlCambio = `https://proyecto-movexa.onrender.com/webview_asientos.html?reagendar=${encodeURIComponent(detail.codigo)}&origen=${origenSlug}&phone=${from}`;
                            await sendCtaUrlButton(
                                from,
                                '🔄 Cambiar Horario / Fecha',
                                `Perfecto 😊 Para reagendar tu boleto *${detail.codigo}* (${detail.ruta} · ${detail.fecha} ${detail.hora12}, asientos ${detail.asientosTxt}), toca el botón y elige tu nuevo horario y asientos. ✨`,
                                'Cambiar mi horario',
                                urlCambio
                            );
                        }
                    } else if (actionId.startsWith('APPROVE_TRANSF_')) {
                        const baseCode = actionId.replace('APPROVE_TRANSF_', '');
                        await handleReviewerTransferDecision(from, baseCode, 'APPROVE');
                    } else if (actionId.startsWith('REJECT_TRANSF_')) {
                        const baseCode = actionId.replace('REJECT_TRANSF_', '');
                        await handleReviewerTransferDecision(from, baseCode, 'REJECT');
                    }
                } else if (messageType === 'image' || messageType === 'document') {
                    await handleIncomingReceipt(from, messageType, message[messageType]);
                } else if (messageType === 'button') {
                    // Respuestas de botones Quick Reply de plantillas aprobadas de Meta (>24h)
                    const btnPayload = String(message.button?.payload || message.button?.text || '').toLowerCase();
                    const activas = await findActiveReservationsByPhone(from);
                    if (activas.length === 0) {
                        await sendTextMessage(from, '😊 No encontramos reservaciones activas ligadas a tu número. Escribe *hola* si deseas apartar un lugar. 🚐');
                    } else {
                        const targetCode = activas[0].codigo;
                        if (btnPayload.includes('cancel')) {
                            await handleCancelTrip(from, targetCode);
                        } else {
                            await handleConfirmTrip(from, targetCode);
                        }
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

async function sendMediaByIdMessage(to, type, mediaId, caption, filename) {
    try {
        const mediaPayload = type === 'document'
            ? { id: mediaId, caption: caption || '', filename: filename || 'comprobante.pdf' }
            : { id: mediaId, caption: caption || '' };

        const resp = await axios.post(
            `https://graph.facebook.com/v18.0/${PHONE_NUMBER_ID}/messages`,
            {
                messaging_product: 'whatsapp',
                to: to,
                type: type,
                [type]: mediaPayload
            },
            { headers: { 'Authorization': `Bearer ${WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' } }
        );
        console.log(`✅ Comprobante (${type}) reenviado a ${to}:`, resp.data);
    } catch (err) {
        console.error(`❌ ERROR Meta API (sendMediaByIdMessage - ${type}):`, err.response?.data || err.message);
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

async function sendInteractiveButtons(to, headerText, bodyText, footerText, buttons) {
    try {
        const resp = await axios.post(
            `https://graph.facebook.com/v18.0/${PHONE_NUMBER_ID}/messages`,
            {
                messaging_product: 'whatsapp',
                recipient_type: 'individual',
                to: to,
                type: 'interactive',
                interactive: {
                    type: 'button',
                    header: { type: 'text', text: headerText.slice(0, 60) },
                    body: { text: bodyText.slice(0, 1024) },
                    footer: { text: (footerText || 'MOVEXA Transporte Express').slice(0, 60) },
                    action: {
                        buttons: buttons.slice(0, 3).map(b => ({
                            type: 'reply',
                            reply: {
                                id: String(b.id).slice(0, 256),
                                title: String(b.title).slice(0, 20)
                            }
                        }))
                    }
                }
            },
            { headers: { 'Authorization': `Bearer ${WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' } }
        );
        console.log(`✅ Botones interactivos enviados a ${to}:`, resp.data);
    } catch (err) {
        console.error('❌ ERROR DETALLADO DESDE META GRAPH API (sendInteractiveButtons):', err.response?.data || err.message);
    }
}

async function sendInteractiveList(to, headerText, bodyText, footerText, buttonText, rows) {
    try {
        const resp = await axios.post(
            `https://graph.facebook.com/v18.0/${PHONE_NUMBER_ID}/messages`,
            {
                messaging_product: 'whatsapp',
                recipient_type: 'individual',
                to: to,
                type: 'interactive',
                interactive: {
                    type: 'list',
                    header: { type: 'text', text: headerText.slice(0, 60) },
                    body: { text: bodyText.slice(0, 1024) },
                    footer: { text: (footerText || 'MOVEXA Transporte Express').slice(0, 60) },
                    action: {
                        button: buttonText.slice(0, 20),
                        sections: [{ title: 'Tus reservaciones', rows: rows.slice(0, 10) }]
                    }
                }
            },
            { headers: { 'Authorization': `Bearer ${WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' } }
        );
        console.log(`✅ Lista interactiva enviada a ${to}:`, resp.data);
    } catch (err) {
        console.error('❌ ERROR DETALLADO DESDE META GRAPH API (sendInteractiveList):', err.response?.data || err.message);
    }
}

async function sendCtaUrlButton(to, headerText, bodyText, displayText, url) {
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
                    footer: { text: 'MOVEXA Transporte Express · Viaja cómodo y seguro' },
                    action: {
                        name: 'cta_url',
                        parameters: { display_text: displayText, url: url }
                    }
                }
            },
            { headers: { 'Authorization': `Bearer ${WHATSAPP_TOKEN}`, 'Content-Type': 'application/json' } }
        );
        console.log(`✅ Botón CTA URL enviado a ${to}:`, resp.data);
    } catch (err) {
        console.error('❌ ERROR DETALLADO DESDE META GRAPH API (sendCtaUrlButton):', err.response?.data || err.message);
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
                    footer: { text: 'MOVEXA Transporte Express · ¡Te esperamos!' },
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
                    header: { type: 'text', text: '🚐 ¡Hola! Bienvenido a MOVEXA' },
                    body: { text: 'Qué gusto saludarte 😊 Estamos listos para llevarte cómodo y seguro entre *Teziutlán y Puebla*.\n\n¿Hacia dónde viajamos hoy? 👇' },
                    footer: { text: 'También puedes escribir: transferencia, cancelar o cambiar' },
                    action: {
                        buttons: [
                            { type: 'reply', reply: { id: 'BTN_TEZ_PUE', title: 'Teziutlán ➔ Puebla' } },
                            { type: 'reply', reply: { id: 'BTN_PUE_TEZ', title: 'Puebla ➔ Teziutlán' } },
                            { type: 'reply', reply: { id: 'BTN_PAGOS', title: 'Datos de Pago' } }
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

async function sendTripReminderMessage(g, forceTemplate = false) {
    const hoursSinceBooking = g.fechaCreacion
        ? (Date.now() - new Date(g.fechaCreacion).getTime()) / (1000 * 60 * 60)
        : 999;

    const firstCode = g.codigo || (g.codigos ? [...g.codigos][0] : '');
    const codigosTxt = g.codigos ? [...g.codigos].join(', ') : g.codigo;

    if ((forceTemplate || hoursSinceBooking >= 23) && REMINDER_TEMPLATE_NAME) {
        await sendReminderTemplate(g.tel, REMINDER_TEMPLATE_NAME, [
            g.nombre,
            g.hora12,
            g.ruta,
            g.asientosTxt,
            codigosTxt
        ]);
        return { mode: 'plantilla' };
    }

    const notaPago = g.tienePendienteEfectivo
        ? '\n\n💡 *Pago en efectivo:* Porfa preséntate *15 minutos antes* para conservar tu lugar.'
        : '';
    const msg = `¡Hola, *${g.nombre}*! 😊 Tu viaje en *MOVEXA* sale en *30 minutos* (${g.hora12}).\n\n🚐 *Ruta:* ${g.ruta}\n💺 *Asientos:* ${g.asientosTxt}\n🎟️ *Código:* ${codigosTxt}${notaPago}\n\n¿Nos confirmas si todo sigue en pie para esperarte? 👇`;

    await sendInteractiveButtons(
        g.tel,
        '⏰ ¡Tu viaje sale pronto!',
        msg,
        'Toca una opción para confirmar',
        [
            { id: `CONFIRM_VIAJE_${firstCode}`, title: '✅ Sí, sí viajo' },
            { id: `CANCEL_VIAJE_${firstCode}`, title: '❌ Cancelar viaje' }
        ]
    );
    return { mode: 'interactivo' };
}

async function checkAndSendTripReminders() {
    if (!WHATSAPP_TOKEN || !PHONE_NUMBER_ID) return;
    try {
        const nowMxStr = new Date().toLocaleString('en-US', { timeZone: 'America/Mexico_City' });
        const nowMx = new Date(nowMxStr);
        const today = getTodayMexico();

        const resp = await axios.get(
            `${SUPABASE_BASE}/rest/v1/viajes_diarios?fecha=eq.${today}&select=id,unidad_id,estatus,corridas(origen,destino,hora_salida)`,
            { headers: supaHeaders() }
        );
        const viajes = resp.data || [];
        if (viajes.length === 0) return;

        for (const v of viajes) {
            if (v.estatus === 'CANCELADO') continue;
            const c = v.corridas;
            if (!c || !c.hora_salida) continue;
            const [hh, mm] = c.hora_salida.split(':').map(Number);
            const tripTime = new Date(nowMx);
            tripTime.setHours(hh, mm, 0, 0);

            const diffMin = (tripTime.getTime() - nowMx.getTime()) / 60000;
            // Se dispara una sola vez exactamente ~30 minutos antes de la salida
            if (diffMin >= 29 && diffMin <= 31) {
                const resResp = await axios.get(
                    `${SUPABASE_BASE}/rest/v1/reservaciones?viaje_id=eq.${v.id}&estatus_abordaje=eq.NO_ABORDADO&select=codigo_reserva,numero_asiento,fecha_creacion,estatus_pago,pasajeros(nombre,whatsapp_id,telefono)`,
                    { headers: supaHeaders() }
                );
                const rows = resResp.data || [];
                const grouped = new Map();
                for (const r of rows) {
                    const base = String(r.codigo_reserva || '').split('-').slice(0, 2).join('-');
                    const tel = formatMexicanPhone(r.pasajeros?.whatsapp_id || r.pasajeros?.telefono || '');
                    if (!tel || tel.startsWith('LOCAL')) continue;
                    if (!grouped.has(tel)) {
                        grouped.set(tel, {
                            tel,
                            nombre: r.pasajeros?.nombre || 'Pasajero',
                            fechaCreacion: r.fecha_creacion || null,
                            tienePendienteEfectivo: false,
                            codigos: new Set(),
                            asientos: []
                        });
                    }
                    const entry = grouped.get(tel);
                    if (base) entry.codigos.add(base);
                    if ((r.estatus_pago || 'PENDIENTE') === 'PENDIENTE') entry.tienePendienteEfectivo = true;
                    if (r.fecha_creacion && (!entry.fechaCreacion || new Date(r.fecha_creacion) > new Date(entry.fechaCreacion))) {
                        entry.fechaCreacion = r.fecha_creacion;
                    }
                    entry.asientos.push(Number(r.numero_asiento));
                }

                for (const g of grouped.values()) {
                    const key = `${today}_${v.id}_${g.tel}`;
                    if (sentReminders.has(key)) continue;
                    sentReminders.add(key);

                    const h12 = formatHora12(c.hora_salida);
                    const ruta = `${c.origen} ➔ ${c.destino}`;
                    const asientosTxt = [...new Set(g.asientos)].sort((a, b) => a - b).map(n => `#${n}`).join(', ');
                    const firstCode = [...g.codigos][0] || '';

                    await sendTripReminderMessage({
                        tel: g.tel,
                        nombre: g.nombre,
                        hora12: h12,
                        ruta,
                        asientosTxt,
                        codigo: firstCode,
                        codigos: g.codigos,
                        tienePendienteEfectivo: g.tienePendienteEfectivo,
                        fechaCreacion: g.fechaCreacion
                    });
                }
            }
        }
    } catch (err) {
        console.error('⚠️ Error en recordatorios:', err.message);
    }
}

async function cleanExpiredPendingTransfers() {
    try {
        const cutoffMs = Date.now() - TRANSFER_HOLD_MINUTES * 60 * 1000;
        const resp = await axios.get(
            `${SUPABASE_BASE}/rest/v1/reservaciones?estatus_pago=eq.PENDIENTE_TRANSF&estatus_abordaje=eq.NO_ABORDADO&select=codigo_reserva,fecha_creacion,pasajeros(nombre,whatsapp_id,telefono)`,
            { headers: supaHeaders() }
        );
        const rows = resp.data || [];
        const toExpire = new Map();
        for (const r of rows) {
            const baseCode = String(r.codigo_reserva || '').split('-').slice(0, 2).join('-');
            if (!baseCode || receiptsSubmitted.has(baseCode)) continue;
            const createdMs = r.fecha_creacion ? new Date(r.fecha_creacion).getTime() : 0;
            if (createdMs && createdMs <= cutoffMs) {
                if (!toExpire.has(baseCode)) {
                    toExpire.set(baseCode, {
                        nombre: r.pasajeros?.nombre || 'Pasajero',
                        tel: formatMexicanPhone(r.pasajeros?.whatsapp_id || r.pasajeros?.telefono || '')
                    });
                }
            }
        }

        for (const [baseCode, info] of toExpire.entries()) {
            await axios.delete(
                `${SUPABASE_BASE}/rest/v1/reservaciones?codigo_reserva=like.${encodeURIComponent(baseCode)}*`,
                { headers: supaHeaders() }
            );
            console.log(`⏰ Apartado por transferencia expirado y liberado: ${baseCode}`);
            if (info.tel && !info.tel.startsWith('LOCAL') && !info.tel.startsWith('ABORDO') && WHATSAPP_TOKEN && PHONE_NUMBER_ID) {
                await sendTextMessage(
                    info.tel,
                    `⏰ *Apartado expirado (${baseCode})*\n\nHola, ${info.nombre}. Como no recibimos tu comprobante en ${TRANSFER_HOLD_MINUTES} minutos, liberamos tus lugares para otros pasajeros.\n\nSi aún deseas viajar, escribe *hola* y con gusto te ayudamos a apartar de nuevo. 🚐`
                );
            }
        }
    } catch (err) {
        console.error('⚠️ Error limpiando transferencias expiradas:', err.message);
    }
}

setInterval(checkAndSendTripReminders, 60 * 1000);
setInterval(cleanExpiredPendingTransfers, 60 * 1000);

app.listen(PORT, () => {
    console.log(`🚀 Servidor Webhook de MOVEXA listo en puerto ${PORT}`);
});