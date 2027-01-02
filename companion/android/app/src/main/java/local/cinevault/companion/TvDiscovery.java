package local.cinevault.companion;

import org.json.JSONObject;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.DatagramPacket;
import java.net.DatagramSocket;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.net.SocketTimeoutException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.MessageDigest;
import java.security.SecureRandom;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import java.util.ArrayList;
import java.util.Enumeration;
import java.util.LinkedHashMap;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

final class TvDiscovery {
    static final int PORT = 47831;
    private static final SecureRandom RANDOM = new SecureRandom();
    private static final int WINDOW_MS = 1700;
    private static final Pattern REPLY = Pattern.compile(
        "CINEVAULT_SERVER/1 ([a-f0-9]{24}) ([a-f0-9-]{36}) ([A-Za-z0-9 ._-]{1,48})");
    private static final Pattern ID = Pattern.compile("[a-f0-9-]{36}");

    static final class Pc {
        final String origin;
        final String id;
        final String name;

        Pc(String origin, String id, String name) {
            this.origin = origin;
            this.id = id;
            this.name = name;
        }
    }

    static List<Pc> find() throws IOException {
        String nonce = UUID.randomUUID().toString().replace("-", "").substring(0, 24);
        byte[] query = ("CINEVAULT_DISCOVER/1 " + nonce).getBytes(StandardCharsets.UTF_8);
        Set<InetAddress> targets = broadcastAddresses();
        Map<String, Pc> found = new LinkedHashMap<>();
        try (DatagramSocket socket = new DatagramSocket()) {
            socket.setBroadcast(true);
            long start = android.os.SystemClock.elapsedRealtime();
            send(socket, query, targets);
            boolean resent = false;
            while (found.size() < 16 && !Thread.currentThread().isInterrupted()) {
                long remaining = WINDOW_MS - (android.os.SystemClock.elapsedRealtime() - start);
                if (remaining <= 0) break;
                if (!resent && remaining <= WINDOW_MS - 500) {
                    send(socket, query, targets);
                    resent = true;
                }
                socket.setSoTimeout((int) Math.min(remaining, 250));
                byte[] buffer = new byte[133];
                DatagramPacket message = new DatagramPacket(buffer, buffer.length);
                try {
                    socket.receive(message);
                } catch (SocketTimeoutException timeout) {
                    continue;
                }
                String host = message.getAddress().getHostAddress();
                if (message.getPort() != PORT || message.getLength() > 132 || !privateAddress(host)) continue;
                Matcher reply = REPLY.matcher(new String(buffer, 0, message.getLength(), StandardCharsets.UTF_8));
                if (reply.matches() && reply.group(1).equals(nonce)) {
                    String origin = "http://" + host + ":" + PORT;
                    found.put(origin, new Pc(origin, reply.group(2), reply.group(3)));
                }
            }
        }
        return new ArrayList<>(found.values());
    }

    private static Set<InetAddress> broadcastAddresses() throws IOException {
        Set<InetAddress> targets = new LinkedHashSet<>();
        targets.add(InetAddress.getByName("255.255.255.255"));
        try {
            Enumeration<NetworkInterface> interfaces = NetworkInterface.getNetworkInterfaces();
            while (interfaces != null && interfaces.hasMoreElements()) {
                NetworkInterface network = interfaces.nextElement();
                if (!network.isUp() || network.isLoopback()) continue;
                for (InterfaceAddress address : network.getInterfaceAddresses()) {
                    InetAddress broadcast = address.getBroadcast();
                    if (broadcast != null && privateAddress(address.getAddress().getHostAddress())) targets.add(broadcast);
                }
            }
        } catch (SocketException | SecurityException restricted) {
            // A device can restrict interface enumeration and still allow the LAN broadcast.
        }
        return targets;
    }

    private static void send(DatagramSocket socket, byte[] request, Set<InetAddress> targets) throws IOException {
        IOException failure = null;
        boolean sent = false;
        for (InetAddress target : targets) {
            try {
                socket.send(new DatagramPacket(request, request.length, target, PORT));
                sent = true;
            } catch (IOException error) {
                failure = error;
            }
        }
        if (!sent && failure != null) throw failure;
    }

    static boolean privateAddress(String host) {
        if (host == null || !host.matches("(?:10\\.|192\\.168\\.|172\\.(?:1[6-9]|2[0-9]|3[01])\\.|169\\.254\\.)(?:[0-9]{1,3}\\.)*[0-9]{1,3}")) return false;
        String[] octets = host.split("\\.");
        if (octets.length != 4) return false;
        for (String octet : octets) {
            int value = Integer.parseInt(octet);
            if (value > 255 || !octet.equals(String.valueOf(value))) return false;
        }
        return true;
    }

    static String secret() {
        byte[] bytes = new byte[32];
        RANDOM.nextBytes(bytes);
        return hex(bytes);
    }

    private static String hex(byte[] bytes) {
        StringBuilder text = new StringBuilder(bytes.length * 2);
        for (byte value : bytes) {
            text.append(Character.forDigit((value & 255) >>> 4, 16));
            text.append(Character.forDigit(value & 15, 16));
        }
        return text.toString();
    }

    private static byte[] unhex(String text) {
        byte[] bytes = new byte[text.length() / 2];
        for (int i = 0; i < bytes.length; i++) {
            bytes[i] = (byte) Integer.parseInt(text.substring(i * 2, i * 2 + 2), 16);
        }
        return bytes;
    }

    private static String proof(byte[] secret, String direction, String id, String nonce, String challenge)
            throws GeneralSecurityException {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(secret, "HmacSHA256"));
        String payload = "cinevault-tv-reconnect-v1\n" + direction + "\n" + id + "\n" + nonce + "\n" + challenge;
        return hex(mac.doFinal(payload.getBytes(StandardCharsets.UTF_8)));
    }

    static String ticket(String origin, String id, String secret, boolean legacy) {
        if (id == null || !ID.matcher(id).matches() || secret == null || !secret.matches("[a-f0-9]{64}")) return null;
        try {
            byte[] key = unhex(secret);
            String device = legacy ? "legacy" : hex(MessageDigest.getInstance("SHA-256").digest(key)).substring(0, 32);
            String nonce = secret().substring(0, 32);
            JSONObject info = request(origin, "/tv/reconnect", device, nonce);
            String challenge = info.getString("challenge");
            String signature = info.getString("proof");
            if (id.equals(info.getString("id")) && challenge.matches("[a-f0-9]{32}") &&
                signature.matches("[a-f0-9]{64}") &&
                MessageDigest.isEqual(unhex(signature), unhex(proof(key, "server", id, nonce, challenge)))) {
                return proof(key, "ticket", id, nonce, challenge);
            }
        } catch (IOException | org.json.JSONException | GeneralSecurityException unavailable) {
            return null;
        }
        return null;
    }

    static Pc verify(String origin, String expectedId) {
        try {
            JSONObject info = request(origin, "/discovery", null, null);
            String id = info.getString("id");
            String name = info.getString("name");
            if (ID.matcher(id).matches() && (expectedId == null || expectedId.equals(id)) &&
                name.matches("[A-Za-z0-9 ._-]{1,48}")) return new Pc(origin, id, name);
        } catch (IOException | org.json.JSONException unavailable) {
            return null;
        }
        return null;
    }

    private static JSONObject request(String origin, String route, String device, String nonce)
            throws IOException, org.json.JSONException {
        URL target = new URL(origin + route);
        if (!"http".equals(target.getProtocol()) || !privateAddress(target.getHost()) ||
            target.getPort() != PORT || target.getUserInfo() != null) throw new IOException("Expected LAN server");
        HttpURLConnection connection = (HttpURLConnection) target.openConnection(java.net.Proxy.NO_PROXY);
        connection.setConnectTimeout(700);
        connection.setReadTimeout(700);
        connection.setInstanceFollowRedirects(false);
        if (device != null) {
            connection.setRequestMethod("POST");
            connection.setRequestProperty("X-CineVault-Device", device);
            connection.setRequestProperty("X-CineVault-Nonce", nonce);
        }
        try {
            if (connection.getResponseCode() != 200) throw new IOException("PC unavailable");
            byte[] buffer = new byte[512];
            try (InputStream stream = connection.getInputStream();
                 ByteArrayOutputStream body = new ByteArrayOutputStream()) {
                int count;
                while ((count = stream.read(buffer)) != -1) {
                    if (body.size() + count > 512) throw new IOException("Invalid PC response");
                    body.write(buffer, 0, count);
                }
                return new JSONObject(new String(body.toByteArray(), StandardCharsets.UTF_8));
            }
        } finally {
            connection.disconnect();
        }
    }

    private TvDiscovery() {}
}
