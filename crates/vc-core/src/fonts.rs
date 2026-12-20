use crate::error::{Error, Result};
use std::fs;

/// Devuelve el nombre de familia tipográfica de un archivo TTF/OTF/TTC.
pub fn font_family_name(path: &str) -> Result<String> {
    let bytes = fs::read(path).map_err(|error| {
        Error::Other(format!("No se pudo leer la fuente tipográfica: {error}"))
    })?;
    parse_font_family(&bytes).ok_or_else(|| {
        Error::Other(
            "No se pudo leer el nombre de la fuente. Se admiten archivos TTF u OTF."
                .to_string(),
        )
    })
}

fn parse_font_family(data: &[u8]) -> Option<String> {
    if data.len() < 12 {
        return None;
    }
    let table_dir_offset = if &data[0..4] == b"ttcf" {
        if data.len() < 16 {
            return None;
        }
        u32::from_be_bytes(data[12..16].try_into().ok()?) as usize
    } else {
        0
    };
    if data.len() < table_dir_offset + 12 {
        return None;
    }
    let num_tables =
        u16::from_be_bytes([data[table_dir_offset + 4], data[table_dir_offset + 5]]) as usize;
    let mut name_offset = None;
    let mut name_length = 0usize;
    for index in 0..num_tables {
        let record = table_dir_offset + 12 + index * 16;
        if record + 16 > data.len() {
            break;
        }
        if &data[record..record + 4] == b"name" {
            let offset = u32::from_be_bytes(data[record + 8..record + 12].try_into().ok()?) as usize;
            let length =
                u32::from_be_bytes(data[record + 12..record + 16].try_into().ok()?) as usize;
            name_offset = Some(offset);
            name_length = length;
            break;
        }
    }
    let offset = name_offset?;
    if offset + 6 > data.len() {
        return None;
    }
    let end = offset.saturating_add(name_length).min(data.len());
    let table = &data[offset..end];
    if table.len() < 6 {
        return None;
    }
    let count = u16::from_be_bytes([table[2], table[3]]) as usize;
    let string_offset = u16::from_be_bytes([table[4], table[5]]) as usize;
    // La familia es común a todos los grosores. libass encuentra un archivo
    // concreto por su nombre completo (TrueType) o PostScript (OpenType CFF).
    let exact_name_id = if &data[table_dir_offset..table_dir_offset + 4] == b"OTTO" {
        6
    } else {
        4
    };
    let mut best: Option<(u8, String)> = None;
    for index in 0..count {
        let record = 6 + index * 12;
        if record + 12 > table.len() {
            break;
        }
        let platform = u16::from_be_bytes([table[record], table[record + 1]]);
        let encoding = u16::from_be_bytes([table[record + 2], table[record + 3]]);
        let language = u16::from_be_bytes([table[record + 4], table[record + 5]]);
        let name_id = u16::from_be_bytes([table[record + 6], table[record + 7]]);
        let name_score = match name_id {
            id if id == exact_name_id => 12,
            16 => 8,
            1 => 4,
            _ => continue,
        };
        let length = u16::from_be_bytes([table[record + 8], table[record + 9]]) as usize;
        let string_pos = u16::from_be_bytes([table[record + 10], table[record + 11]]) as usize;
        let start = string_offset.saturating_add(string_pos);
        let end = start.saturating_add(length);
        if length == 0 || end > table.len() {
            continue;
        }
        let raw = &table[start..end];
        let decoded = match platform {
            0 | 3 => decode_utf16_be(raw),
            1 if encoding == 0 => raw.iter().map(|&byte| byte as char).collect(),
            _ => continue,
        };
        let trimmed = decoded.trim().to_string();
        if trimmed.is_empty() {
            continue;
        }
        let score = name_score
            + (if platform == 3 { 2 } else { 0 })
            + (if language == 0x0409 { 1 } else { 0 });
        if best.as_ref().is_none_or(|(current, _)| score > *current) {
            best = Some((score, trimmed));
        }
    }
    best.map(|(_, name)| name)
}

fn decode_utf16_be(bytes: &[u8]) -> String {
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|chunk| u16::from_be_bytes([chunk[0], chunk[1]]))
        .collect();
    char::decode_utf16(units)
        .map(|result| result.unwrap_or(char::REPLACEMENT_CHARACTER))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn synthetic_font(family: &str) -> Vec<u8> {
        let name = family.encode_utf16();
        let mut utf16 = Vec::new();
        for unit in name {
            utf16.extend_from_slice(&unit.to_be_bytes());
        }
        let string_offset = 6usize + 12;
        let mut name_table = Vec::new();
        name_table.extend_from_slice(&0u16.to_be_bytes()); // format
        name_table.extend_from_slice(&1u16.to_be_bytes()); // count
        name_table.extend_from_slice(&(string_offset as u16).to_be_bytes());
        name_table.extend_from_slice(&3u16.to_be_bytes()); // platform Windows
        name_table.extend_from_slice(&1u16.to_be_bytes()); // encoding
        name_table.extend_from_slice(&0x0409u16.to_be_bytes()); // en-US
        name_table.extend_from_slice(&1u16.to_be_bytes()); // family
        name_table.extend_from_slice(&(utf16.len() as u16).to_be_bytes());
        name_table.extend_from_slice(&0u16.to_be_bytes()); // offset
        name_table.extend_from_slice(&utf16);

        let mut font = Vec::new();
        font.extend_from_slice(&0x0001_0000u32.to_be_bytes());
        font.extend_from_slice(&1u16.to_be_bytes()); // numTables
        font.extend_from_slice(&[0u8; 6]);
        font.extend_from_slice(b"name");
        font.extend_from_slice(&0u32.to_be_bytes()); // checksum
        font.extend_from_slice(&(12u32 + 16).to_be_bytes()); // offset
        font.extend_from_slice(&(name_table.len() as u32).to_be_bytes());
        font.extend_from_slice(&name_table);
        font
    }

    #[test]
    fn lee_familia_de_tabla_name() {
        let data = synthetic_font("Montserrat");
        assert_eq!(parse_font_family(&data).as_deref(), Some("Montserrat"));
    }

    #[test]
    fn prefiere_el_nombre_que_identifica_el_grosor() {
        // Nombre completo (id 4) en TrueType; en CFF se ignora y vale la familia.
        let mut data = synthetic_font("Poppins SemiBold");
        let name_table = 12 + 16;
        data[name_table + 6 + 7] = 4;
        assert_eq!(
            parse_font_family(&data).as_deref(),
            Some("Poppins SemiBold")
        );
        data[0..4].copy_from_slice(b"OTTO");
        assert_eq!(parse_font_family(&data), None);
        data[name_table + 6 + 7] = 6;
        assert!(parse_font_family(&data).is_some());
    }
}
