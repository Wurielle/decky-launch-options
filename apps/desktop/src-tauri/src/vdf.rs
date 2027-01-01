//! Steam's text KeyValues format. Keep source offsets so editing one option
//! never requires serializing the rest of the user's config.
use std::ops::Range;

pub struct Object {
    pub entries: Vec<Entry>,
    end: usize,
}

pub struct Entry {
    pub key: String,
    key_span: Range<usize>,
    span: Range<usize>,
    value: Value,
}

enum Value {
    Text(String),
    Object(Object),
}

impl Entry {
    pub fn text(&self) -> Option<&str> {
        match &self.value {
            Value::Text(s) => Some(s),
            _ => None,
        }
    }

    pub fn object(&self) -> Result<&Object, String> {
        match &self.value {
            Value::Object(o) => Ok(o),
            _ => Err("Expected a VDF section.".into()),
        }
    }
}

impl Object {
    pub fn get(&self, key: &str) -> Result<Option<&Entry>, String> {
        let mut matches = self
            .entries
            .iter()
            .filter(|e| e.key.eq_ignore_ascii_case(key));
        let first = matches.next();
        if matches.next().is_some() {
            return Err(format!("Duplicate {key} in the client configuration."));
        }
        Ok(first)
    }

    pub fn text(&self, key: &str) -> Option<&str> {
        self.get(key).ok()??.text()
    }

    pub fn section(&self, key: &str) -> Result<&Object, String> {
        self.get(key)?
            .ok_or_else(|| format!("Missing {key} section."))?
            .object()
    }

    pub fn options(&self, app_id: u32) -> Result<&str, String> {
        let mut current = self;
        for key in ["Software", "Valve", "Steam", "apps", &app_id.to_string()] {
            let Some(entry) = current.get(key)? else {
                return Ok("");
            };
            current = entry.object()?;
        }
        match current.get("LaunchOptions")? {
            None => Ok(""),
            Some(e) => e
                .text()
                .ok_or_else(|| "Invalid LaunchOptions value.".into()),
        }
    }

    pub fn edit(&self, input: &str, app_id: u32, value: &str) -> Result<String, String> {
        let mut edited = input.to_owned();
        let id = app_id.to_string();
        let path = ["Software", "Valve", "Steam", "apps", &id];
        let mut current = self;
        let mut depth = 0;
        for key in path {
            let Some(entry) = current.get(key)? else {
                break;
            };
            current = entry.object()?;
            depth += 1;
        }
        if depth == path.len()
            && let Some(entry) = current.get("LaunchOptions")?
        {
            if entry.text().is_none() {
                return Err("Invalid LaunchOptions value.".into());
            }
            if value.is_empty() {
                // Keep any whitespace and comments between the key and its value.
                edited.replace_range(entry.span.clone(), "");
                edited.replace_range(entry.key_span.clone(), "");
            } else {
                edited.replace_range(entry.span.clone(), &quote(value));
            }
        } else if !value.is_empty() {
            let newline = if input.contains("\r\n") { "\r\n" } else { "\n" };
            let mut field = format!("\"LaunchOptions\"\t\t{}", quote(value));
            for i in (depth..path.len()).rev() {
                let indent = "\t".repeat(i + 1);
                field = format!(
                    "\"{}\"{newline}{indent}{{{newline}{indent}\t{field}{newline}{indent}}}",
                    path[i]
                );
            }
            let indent = "\t".repeat(depth);
            edited.insert_str(
                current.end,
                &format!("{newline}{indent}\t{field}{newline}{indent}"),
            );
        }
        Ok(edited)
    }
}

fn quote(value: &str) -> String {
    let escaped = value
        .replace('\\', "\\\\")
        .replace('"', "\\\"")
        .replace('\n', "\\n")
        .replace('\r', "\\r")
        .replace('\t', "\\t");
    format!("\"{escaped}\"")
}

pub fn parse(input: &str) -> Result<Object, String> {
    if input.contains('\0') {
        return Err("Unexpected NUL in VDF.".into());
    }
    let mut parser = Parser {
        input,
        pos: if input.starts_with('\u{feff}') { 3 } else { 0 },
    };
    let root = parser.object(0)?;
    if root.entries.len() != 1 {
        return Err("Expected a single VDF root.".into());
    }
    Ok(root)
}

struct Parser<'a> {
    input: &'a str,
    pos: usize,
}

impl Parser<'_> {
    fn peek(&mut self) -> Option<char> {
        loop {
            let rest = &self.input[self.pos..];
            let c = rest.chars().next()?;
            if c.is_ascii_whitespace() {
                self.pos += 1;
            } else if rest.starts_with("//") {
                self.pos += rest.find('\n').unwrap_or(rest.len());
            } else {
                return Some(c);
            }
        }
    }

    fn token(&mut self) -> Result<String, String> {
        let rest = &self.input[self.pos..];
        if !rest.starts_with('"') {
            let len = rest
                .find(|c: char| c.is_ascii_whitespace() || matches!(c, '{' | '}' | '"'))
                .unwrap_or(rest.len());
            if len == 0 {
                return Err("Expected a VDF token.".into());
            }
            self.pos += len;
            return Ok(rest[..len].to_owned());
        }
        self.pos += 1;
        let mut out = String::new();
        let mut escape = false;
        for c in rest[1..].chars() {
            self.pos += c.len_utf8();
            if escape {
                let decoded = match c {
                    'n' => '\n',
                    't' => '\t',
                    'r' => '\r',
                    '\\' | '"' => c,
                    _ => {
                        out.push('\\');
                        c
                    }
                };
                out.push(decoded);
                escape = false;
            } else if c == '\\' {
                escape = true;
            } else if c == '"' {
                return Ok(out);
            } else {
                out.push(c);
            }
        }
        Err("Unterminated VDF string.".into())
    }

    fn object(&mut self, depth: usize) -> Result<Object, String> {
        if depth > 128 {
            return Err("VDF nesting limit exceeded.".into());
        }
        let mut entries = Vec::new();
        loop {
            match self.peek() {
                None if depth == 0 => break,
                Some('}') if depth > 0 => break,
                None | Some('}' | '{') => return Err("Unbalanced VDF braces.".into()),
                _ => {}
            }
            let start = self.pos;
            let key = self.token()?;
            let key_span = start..self.pos;
            let next = self.peek();
            let value_start = self.pos;
            let value = if next == Some('{') {
                self.pos += 1;
                let child = self.object(depth + 1)?;
                self.pos += 1;
                Value::Object(child)
            } else {
                Value::Text(self.token()?)
            };
            entries.push(Entry {
                key,
                key_span,
                span: value_start..self.pos,
                value,
            });
        }
        Ok(Object {
            entries,
            end: self.pos,
        })
    }
}
