export class ResponseFlow {
  private target='';
  private shown='';
  update(text:string,streaming:boolean):void {
    this.target=text;
    if(!streaming)this.shown=text;
  }
  get text():string {return this.shown;}
  get pending():boolean {return this.shown!==this.target;}
  advance():string {return this.finish();}
  finish():string {this.shown=this.target;return this.shown;}
}
