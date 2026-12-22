// Profil SNMP pur : aucune CLI, aucune action.
export default { id: 'snmp-generic', cli: false, cmd: {}, actions: {}, parse: {}, features: { dhcpServer: false, arpTable: true, macTable: true, dhcpReservations: false } }; // ARP / MAC via SNMP uniquement
